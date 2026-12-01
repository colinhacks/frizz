// THE EMPTY QUEUE'S AURORA: what the phone's Queue tab draws when nothing needs the human.
//
// The queue empties and refills many times a day, so this is a resting state and not a celebration
// (2026-12-01, picked from five concepts): no burst and no drawn-in shape, just slow ribbons of light at
// the top of an otherwise empty screen. Each layer (a ribbon, or the words) has one value. `level` is how
// settled that layer is, 0 with an ask waiting and 1 at rest, and a critically damped spring pulls it
// toward its target. An ask that lands halfway through the entrance turns it around from wherever it is,
// keeping its velocity, so a queue that flips in and out quickly never restarts or snaps.
//
// THE DRIFT SETTLES TO A STILL FRAME (2026-12-01). The empty queue is the state the app sits in most, and
// a drift that never stops kept a phone's main thread about 20% busy at 4x CPU throttling (7.8ms a draw,
// 26 draws a second) for as long as the tab stayed open. So the ribbons drift while the sky rises and for
// a few seconds after, slow to a stop (`driftSpeed`), and the loop sleeps on the last frame.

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

/** Full drift for DRIFT_HOLD_S once the sky has risen, then easing to a stop over DRIFT_EASE_S. */
export const DRIFT_HOLD_S = 4
export const DRIFT_EASE_S = 4

/** How fast the ribbons drift, 0–1, `restedFor` seconds after every layer reached its rest at 1. */
export function driftSpeed(restedFor: number): number {
  return 1 - smoothstep(DRIFT_HOLD_S, DRIFT_HOLD_S + DRIFT_EASE_S, restedFor)
}

/** Hermite smoothstep of `x` between `a` and `b`. */
export function smoothstep(a: number, b: number, x: number): number {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)))
  return t * t * (3 - 2 * t)
}

// THE LAYERS ARRIVE ONE AFTER ANOTHER (2026-12-01). One shared level brought all three ribbons and the
// words in as a single block. Now each has its own spring, and each starts after a short delay: the back
// ribbon first, then the middle, then the front, then "All clear" once the ribbons have mostly settled. They leave in
// the opposite order and faster: the words go first and the front ribbon next, so a new ask gets the
// screen as promptly as before. Each layer keeps its own spring across a reversal, so a queue that empties and
// refills mid-entrance turns every layer around from where it is.

/** Seconds after the queue empties that each layer starts to rise: three ribbons, back to front, then the words. */
export const LAYER_DELAY_IN = [0, 0.16, 0.32, 0.55] as const
/** Seconds after an ask arrives that each layer starts to fall: the words and the front ribbon at once. */
export const LAYER_DELAY_OUT = [0.1, 0.05, 0, 0] as const
export const LAYERS = LAYER_DELAY_IN.length
/** The words' layer, the last one. */
export const COPY_LAYER = LAYERS - 1

export interface AuroraState {
  /** What every layer is heading for: 1 empty, 0 with an ask waiting. */
  target: number
  /** Seconds since `target` last changed, which is what each layer's delay counts from. */
  since: number
  layers: Spring[]
}

/** Every layer settled at `level`: 0 hidden, where an entrance starts from, or 1 already shown. */
export function auroraAtRest(level: 0 | 1 = 0): AuroraState {
  return { target: level, since: Infinity, layers: Array.from({ length: LAYERS }, () => ({ level, velocity: 0 })) }
}

/** One step of every layer toward `target`, `dt` in seconds. A layer still in its delay keeps heading where it was. */
export function stepAurora(s: AuroraState, target: number, dt: number): AuroraState {
  const since = target === s.target ? s.since + dt : 0
  const delays = target > 0 ? LAYER_DELAY_IN : LAYER_DELAY_OUT
  const layers = s.layers.map((layer, i) => stepSpring(layer, since >= delays[i]! ? target : 1 - target, dt))
  return { target, since, layers }
}

export function auroraSettled(s: AuroraState): boolean {
  return s.layers.every((l) => l.level === s.target && l.velocity === 0)
}

/** The words' entrance, 0 to 1, off their own layer: eased so they finish arriving as the spring settles. */
export function copyProgress(level: number): number {
  return smoothstep(0.05, 0.9, level)
}

export type Rgb = readonly [number, number, number]

/** `#rrggbb` (what a canvas normalizes an opaque `fillStyle` to) as its three channels; null for anything else. */
export function hexRgb(color: string): Rgb | null {
  const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(color.trim())
  return m ? [parseInt(m[1]!, 16), parseInt(m[2]!, 16), parseInt(m[3]!, 16)] : null
}

// The ribbons' colors are the theme's `--frizz-aurora-1…3` (theme.css), back to front. How they are laid
// down is this file's: dark adds light onto the night ('lighter'); light lays tinted mist over the page,
// stronger, because added light vanishes on a near-white canvas.
const BLEND: Record<"dark" | "light", { alpha: number; blend: GlobalCompositeOperation }> = {
  dark: { alpha: 0.24, blend: "lighter" },
  light: { alpha: 0.2, blend: "source-over" },
}

/**
 * Draw the aurora, each ribbon at its own level (0–1, back to front), at time `t` (seconds) into a `width` ×
 * `height` box, in CSS pixels. Each ribbon drifts down 30px as it comes in; `still` (reduced motion) leaves them in place, fading only.
 * Each ribbon is a run of thin vertical strips that fade in just below its edge and out again, brighter in
 * slow-moving folds, which is what makes it read as curtains of light rather than stacked hills.
 */
export function drawAurora(g: CanvasRenderingContext2D, width: number, height: number, t: number, levels: readonly number[], theme: "dark" | "light", colors: readonly Rgb[], still = false) {
  g.clearRect(0, 0, width, height)
  if (levels.every((level) => level < 0.002)) return
  const { alpha, blend } = BLEND[theme]
  g.globalCompositeOperation = blend
  const step = 3
  colors.forEach((c, b) => {
    const level = levels[b] ?? 0
    if (level < 0.002) return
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
