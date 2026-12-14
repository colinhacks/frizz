import type { QuotaWindow } from "@frizz/shared"
import type { LevelTone } from "./levelTone.ts"

// THE FUEL GAUGE's arithmetic (components/QuotaBar.tsx QuotaGauge): which of a provider's quota windows
// it reads for the model new threads start on, and where on its dial that reading lands. Pure, so
// both halves are pinned by a test rather than by eye.

/**
 * The Claude model FAMILY a quota window can be scoped to: `opus`, `sonnet`, `fable`, `haiku`.
 *
 * Claude reports a weekly cap per model beside the general one (`weekly-opus`, `weekly-sonnet`, and
 * from the modern `limits[]` body a slug of the model's display name, so `weekly-fable` or
 * `weekly-fable-5-1` — server backend/claude-quota.ts). A new-thread box's model is an alias, and its
 * leading letters are the family those keys carry; a thread's own can be a full id (`claude-opus-5-5`), whose
 * family follows the `claude-`. Codex reports no per-model windows, so a Codex model has no family and only
 * its account-wide windows apply.
 */
export function modelFamily(backend: string, model: string | undefined): string | undefined {
  if (backend !== "claude" || !model) return undefined
  return /^(?:claude-)?([a-z]+)/.exec(model.toLowerCase())?.[1]
}

// The remaining % at/below which a window is no longer "a good amount of quota": it enters the warn zone,
// where the gauge's tone drops the calm neutral for the amber alarm — and where a longer cap than the 5h
// window starts to earn the gauge (gaugeWindow).
export const HEALTHY_MIN = 25

// The remaining % at/below which a window is nearly spent, and the warn tone turns to red.
export const CRITICAL_MAX = 8

/** A window's tone by what is left: red when nearly spent, amber in the warn zone, none while healthy. */
export function quotaTone(left: number): LevelTone | undefined {
  return left <= CRITICAL_MAX ? "danger" : left <= HEALTHY_MIN ? "attention" : undefined
}

/**
 * A weekly cap scoped to a model OTHER than `family` (`weekly-opus` while Sonnet is selected, or any scoped
 * cap with no model selected): it does not bind the next turn. The one test for it, read by the gauge and by
 * the account list's Weekly column (UsageCard.tsx accountCells), so the two cannot disagree on which cap counts.
 */
export function scopedElsewhere(key: string, family: string | undefined): boolean {
  return key.startsWith("weekly-") && !(family && (key === `weekly-${family}` || key.startsWith(`weekly-${family}-`)))
}

/**
 * The window the gauge reads: the 5h window, unless a longer cap binding the selected model is in the
 * warn zone (HEALTHY_MIN or less left) with less left than the 5h window — then the tightest such cap.
 *
 * A window binds the model unless it is a weekly cap scoped to a DIFFERENT model: the 5h session and the
 * general weekly bind every model, an unfamiliar future cap might bind any of them, and `weekly-opus`
 * binds Opus alone. So choosing Sonnet over Opus changes the reading exactly when Opus's own weekly cap
 * is the one running out (maintainer 2026-10-26: "it should show usage for the model that's currently
 * selected in the prompt box").
 *
 * It read the tightest PERCENTAGE among those windows until 2026-10-28, and that put the weekly on the
 * gauge for most of the week (maintainer: "The fuel gauge icon often is just showing me my weekly limit
 * when 5 hours would be far more relevant"). Percentages are not comparable across windows: 40% of a
 * week's allowance is several 5h windows' worth, so a weekly with less left than the 5h window is usually
 * still not the wall the next turn meets. A longer cap takes the gauge only once it is low enough to be
 * a warning, and since that is the threshold the gauge turns amber at, the colour announces the switch.
 * The breakdown behind the gauge lists every window either way, the one it reads in full fg.
 *
 * With no 5h window to default to (a provider that reports only longer caps), the tightest binding cap
 * is the reading. Equal readings keep the earlier window.
 */
export function gaugeWindow(windows: readonly QuotaWindow[], family: string | undefined): QuotaWindow | undefined {
  const binding = windows.filter((w) => !scopedElsewhere(w.key, family))
  const pool = binding.length > 0 ? binding : windows
  if (pool.length === 0) return undefined
  const tightest = pool.reduce((a, b) => (b.usedPercent > a.usedPercent ? b : a))
  // Claude and Codex key their 5h window "5h"; a provider with one per family of models says so in `span`.
  const session = pool.find((w) => (w.span ?? w.key) === "5h")
  return session && remainingPercent(tightest) > HEALTHY_MIN ? session : tightest
}

/**
 * The windows that meter one model, for a provider that says so by LIST (QuotaWindow.models): Antigravity
 * shares one weekly limit among its Gemini models and another among the Claude and GPT ones, and names
 * the models in each. `modelId` is the id inside the thread's slug, "" for the configured model. A window
 * with no list meters every model, and a model no list names is read against all of them, since a model
 * newer than the list is more likely metered than free.
 */
export function windowsMetering(windows: readonly QuotaWindow[], modelId: string): QuotaWindow[] {
  const mine = windows.filter((w) => !w.models || w.models.includes(modelId))
  return mine.length > 0 ? mine : [...windows]
}

/** Percent REMAINING in a window, clamped to a whole 0–100. */
export function remainingPercent(window: QuotaWindow): number {
  return Math.max(0, Math.min(100, Math.round(100 - window.usedPercent)))
}

// THE DIAL, in a lucide-style 24-unit box: radius 10, 270° from the lower left, over the top, to the lower
// right, so the glyph reads as a gauge at a glance. Lucide's own `gauge` sweeps 240°, which at 14px paints
// about 10px tall beside a 12.5px plug; 270° paints 11.5px. Angles are screen degrees: clockwise from +x,
// with y pointing down.
//
// E is the lower-left end and F the lower-right, as on a car's fuel gauge: the needle and the lit arc
// climb from E toward F as quota remains. The centre sits 1.4 units low because the sweep leaves the
// bottom 90° open: its ink then spans y 3.4–20.5, centred in the box. The needle swings from a filled
// hub, without which a 14px needle read as a loose dash floating inside the arc.
export const GAUGE = { cx: 12, cy: 13.4, r: 10, start: 135, sweep: 270, needle: 6.5, hub: 2 } as const

function polar(angle: number, r: number): [number, number] {
  const rad = (angle * Math.PI) / 180
  // Rounded to a hundredth of a unit: the path strings stay short and stable across renders.
  const round = (n: number) => Math.round(n * 100) / 100
  return [round(GAUGE.cx + r * Math.cos(rad)), round(GAUGE.cy + r * Math.sin(rad))]
}

/** The dial angle a remaining percentage points at: `start` at 0%, `start + sweep` at 100%. */
export function gaugeAngle(remaining: number): number {
  return GAUGE.start + (GAUGE.sweep * Math.max(0, Math.min(100, remaining))) / 100
}

/** An SVG arc along the dial from one angle to another, clockwise. Empty when they coincide. */
export function gaugeArc(from: number, to: number): string {
  if (to - from <= 0) return ""
  const [x1, y1] = polar(from, GAUGE.r)
  const [x2, y2] = polar(to, GAUGE.r)
  const large = to - from > 180 ? 1 : 0
  return `M${x1} ${y1}A${GAUGE.r} ${GAUGE.r} 0 ${large} 1 ${x2} ${y2}`
}

/** The needle: from the hub toward the dial at the reading's angle, stopping short of the arc. */
export function gaugeNeedle(remaining: number): string {
  const [x, y] = polar(gaugeAngle(remaining), GAUGE.needle)
  return `M${GAUGE.cx} ${GAUGE.cy}L${x} ${y}`
}
