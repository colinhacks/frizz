import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import test from "node:test"
import { PROJECT_COLORS } from "@frizz/shared"

// THE PROJECT COLORS ARE MEASURED, NOT EYEBALLED (theme.css `--project-<name>`).
//
// A project's color is a marker of identity drawn as a 1.5px ring on a 16px square, a few pixels from the
// row's status mark. So three things must hold in every theme, and each is a number here:
//
//   · EVERY NAME HAS A VALUE in dark, in light, and in the light fallback for a page with no stored theme,
//     and the two light blocks agree. A name with no value draws no ring at all, silently.
//   · NO TWO PROJECT COLORS ARE THE SAME COLOR, and NONE IS A STATUS COLOR. Both by ΔE in OKLab, at least
//     MIN_DISTANCE. OKLab's just-noticeable difference is about 0.02, for large patches side by side; a mark
//     this small needs several times that to be told apart at a glance (color discrimination falls off
//     sharply with field size), so 0.06 is three JNDs. And, for the status colors, a hue at least
//     MIN_STATUS_HUE degrees away, the "within 15° is the same color" rule: a ring in live green beside a
//     running thread would read as a state, which is the one thing a project's color must never do.
//   · EVERY COLOR READS ON THE PAGE: 3:1 against the theme's background, WCAG's floor for a graphical
//     mark (1.4.11).
//
// The palette also shares one OKLCH lightness and chroma per theme, so no hue shouts over the others;
// chroma may fall short where sRGB runs out (teal and cyan in light), never above.

const MIN_DISTANCE = 0.06
const MIN_STATUS_HUE = 15
const MIN_CONTRAST = 3
const STATUS = ["live", "shell", "watch", "accent", "danger", "attention"] as const

const css = readFileSync(new URL("../theme.css", import.meta.url), "utf8")
const block = (opener: string) => {
  const start = css.indexOf(opener)
  assert.ok(start >= 0, `theme.css has ${opener}`)
  const body = css.slice(start + opener.length, css.indexOf("\n}", start))
  return Object.fromEntries([...body.matchAll(/(--[\w-]+):\s*([^;]+);/g)].map(([, name, value]) => [name!, value!.trim()]))
}
const THEMES = {
  dark: block(':root, :root[data-theme="dark"] {'),
  light: block(':root[data-theme="light"] {'),
  "light fallback": block(":root:not([data-theme]) {"),
}

type Lab = [number, number, number]
const hexRgb = (hex: string) => {
  assert.match(hex, /^#[0-9a-f]{6}$/i, `${hex} is a 6-digit hex`)
  return [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255) as [number, number, number]
}
const linear = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)
function oklab(hex: string): Lab {
  const [r, g, b] = hexRgb(hex).map(linear) as [number, number, number]
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b)
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b)
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b)
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ]
}
const distance = (a: Lab, b: Lab) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2])
const chroma = (x: Lab) => Math.hypot(x[1], x[2])
const hue = (x: Lab) => ((Math.atan2(x[2], x[1]) * 180) / Math.PI + 360) % 360
const hueGap = (a: number, b: number) => Math.min(Math.abs(a - b), 360 - Math.abs(a - b))
const luminance = (hex: string) => {
  const [r, g, b] = hexRgb(hex).map(linear) as [number, number, number]
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}
const contrast = (a: string, b: string) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number]
  return (hi + 0.05) / (lo + 0.05)
}
const value = (theme: Record<string, string>, name: string) => theme[name]!.split(/\s/)[0]!

test("every project color has a value in every theme, and the two light blocks agree", () => {
  for (const [name, theme] of Object.entries(THEMES)) {
    const declared = Object.keys(theme).filter((key) => key.startsWith("--project-")).sort()
    assert.deepEqual(declared, PROJECT_COLORS.map((c) => `--project-${c}`).sort(), `${name}: exactly the listed names`)
  }
  for (const color of PROJECT_COLORS) {
    assert.equal(THEMES.light[`--project-${color}`], THEMES["light fallback"][`--project-${color}`], color)
  }
})

test("within a theme the colors share one lightness and chroma", () => {
  for (const [name, theme] of Object.entries(THEMES)) {
    const labs = PROJECT_COLORS.map((c) => oklab(theme[`--project-${c}`]!))
    const lightness = labs.map((x) => x[0])
    assert.ok(Math.max(...lightness) - Math.min(...lightness) <= 0.01, `${name}: lightness ${lightness.map((x) => x.toFixed(3))}`)
    const chromas = labs.map(chroma)
    const top = Math.max(...chromas)
    // At most the shared value; below it only where sRGB ran out, never so far the hue goes gray.
    for (const [i, c] of chromas.entries()) assert.ok(c >= top - 0.04, `${name} ${PROJECT_COLORS[i]}: chroma ${c.toFixed(3)} of ${top.toFixed(3)}`)
  }
})

test(`no two project colors are within ΔE ${MIN_DISTANCE} of each other`, () => {
  for (const [name, theme] of Object.entries(THEMES)) {
    for (const [i, a] of PROJECT_COLORS.entries()) {
      for (const b of PROJECT_COLORS.slice(i + 1)) {
        const d = distance(oklab(theme[`--project-${a}`]!), oklab(theme[`--project-${b}`]!))
        assert.ok(d >= MIN_DISTANCE, `${name}: ${a} and ${b} are ΔE ${d.toFixed(3)} apart`)
      }
    }
  }
})

test(`no project color sits on a status color: ΔE ${MIN_DISTANCE} and ${MIN_STATUS_HUE}° of hue away`, () => {
  for (const [name, theme] of Object.entries(THEMES)) {
    for (const color of PROJECT_COLORS) {
      const mine = oklab(theme[`--project-${color}`]!)
      for (const status of STATUS) {
        const theirs = oklab(value(theme, `--frizz-${status}`))
        const d = distance(mine, theirs)
        assert.ok(d >= MIN_DISTANCE, `${name}: ${color} is ΔE ${d.toFixed(3)} from ${status}`)
        const gap = hueGap(hue(mine), hue(theirs))
        assert.ok(gap >= MIN_STATUS_HUE, `${name}: ${color} is ${gap.toFixed(0)}° of hue from ${status}`)
      }
    }
  }
})

test(`every project color reads at ${MIN_CONTRAST}:1 on its theme's background`, () => {
  for (const [name, theme] of Object.entries(THEMES)) {
    for (const color of PROJECT_COLORS) {
      const ratio = contrast(theme[`--project-${color}`]!, value(theme, "--frizz-bg"))
      assert.ok(ratio >= MIN_CONTRAST, `${name}: ${color} is ${ratio.toFixed(2)}:1`)
    }
  }
})

test("the instrument can fail: a status color itself is refused, and two neighbors one step apart are too", () => {
  const live = oklab(value(THEMES.dark, "--frizz-live"))
  assert.ok(distance(live, oklab("#4ac97e")) < MIN_DISTANCE)
  assert.ok(distance(oklab("#24bf9e"), oklab("#20bfa0")) < MIN_DISTANCE)
  assert.ok(hueGap(hue(oklab("#4bc97f")), hue(live)) < MIN_STATUS_HUE)
  assert.ok(contrast("#1a1b1d", value(THEMES.dark, "--frizz-bg")) < MIN_CONTRAST)
})
