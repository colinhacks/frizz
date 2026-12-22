// WHAT EVERY PALETTE PRESET MUST KEEP (lib/themePreset.ts, lib/themePresets/*.ts).
//
// A preset may change the room, never the signs on the wall. Two things are held, per preset and per
// appearance, and the default palette is put through the same checks first, so the floors are known to
// be ones today's app already meets rather than numbers picked in the air:
//
// READABILITY (WCAG 2 contrast ratio, sRGB relative luminance):
//   - fg on every surface it sits on (bg, panel, panel-2, elevated) >= 7    (AAA body text)
//   - muted on the same surfaces                                    >= 4.5  (AA body text)
//   - faint on bg and panel                                         >= 3    (AA large text and UI marks;
//     the default's dark faint is 3.25 on bg, 3.07 on panel)
//   - accent on bg and panel >= 4.5 (it is link and label ink, not only a fill), the text on the accent
//     fill >= 4.5, the user bubble's text on the bubble and the solid button's on the button >= 7
//   - each status mark (live, shell, watch, danger, attention) on bg >= 3   (WCAG 1.4.11, non-text)
//
// DARK STAYS DARK. No surface a dark palette paints, the user bubble included, has a relative luminance
// over 0.05. The bubble was off-white in every dark palette until 2026-12-22, and a long first prompt lit
// up the whole window. It also stays >= 1.2 from panel, the surface a thread is drawn on, so a message
// still reads as a card (the default is the closest, at 1.34).
// The solid button is held the same way, a little brighter because it is small and has to lead: luminance
// at most 0.1, and >= 1.8 from bg, panel and elevated, so it never passes for a quiet or disabled one.
//
// THE INKS A PRESET CANNOT TOUCH STILL READ ON ITS CANVAS. Code, diff and GitHub colors were fitted to the
// default canvases and no preset may restate them (the last test below), so a canvas that strays far
// enough from the default's breaks them with nothing in the preset to blame. A code block is drawn on bg
// (`.md-body pre`) and a card on panel, so on both:
//   - each syntax ink (keyword, function, string, comment, …, the added and removed text) >= 4.5
//     (the default's closest: dark's comment gray at 4.72, light's function violet at 4.71)
//   - each GitHub mark (success, danger, done, attention, accent, neutral) >= 3
//   - a diff's added and removed line bands, laid over the surface, >= 0.02 ΔEok from it: one JND, or the
//     band is gone and only the +/- signs mark the line. The default's closest is light's removed band
//     at 0.030; Sunset's first light canvas (#fdede3) drew it at 0.011.
//
// THE ACCENT KEEPS ITS MEANING. It marks a running sub-agent's live dot beside the shell's blue and the
// watcher's violet, and "awaiting you" beside danger's red (styles.css § .frizz-live-dot). Distance is
// OKLab Euclidean distance (ΔEok), where ~0.02 is a just-noticeable difference:
//   - from live, shell, watch and danger: >= 0.10, five JNDs. The default sits at 0.109 at its closest
//     (light's blue accent against the shell blue #0969da, the same hue told apart by chroma).
//   - from every other status ink (attention, blocked, success, planning, planned, active-status,
//     dismissed, permission-edit, permission-plan): >= 0.04, "not the same color". The default's
//     closest is dark's gold against the attention ochre, 0.056, a pairing styles.css tuned on purpose.
import { test } from "node:test"
import assert from "node:assert/strict"
import { readdirSync, readFileSync } from "node:fs"
import { THEME_PRESETS } from "./themePreset.ts"
import type { CompiledThemePreset, ThemeMode } from "./themePresets/define.ts"

const css = readFileSync(new URL("../theme.css", import.meta.url), "utf8")
const declarations = (block: string) => Object.fromEntries([...block.matchAll(/(--[\w-]+):\s*([^;]+);/g)].map(([, name, value]) => [name, value!.trim()]))
const DEFAULT: Record<ThemeMode, Record<string, string>> = {
  dark: declarations(css.split(':root, :root[data-theme="dark"] {')[1]!.split("}")[0]!),
  light: declarations(css.split(':root[data-theme="light"] {')[1]!.split("}")[0]!),
}

const PRESET_DIR = new URL("./themePresets/", import.meta.url)
const presets: CompiledThemePreset[] = await Promise.all(
  readdirSync(PRESET_DIR).filter((f) => f.endsWith(".ts") && f !== "define.ts").map(async (f) => (await import(new URL(f, PRESET_DIR).href)).default as CompiledThemePreset),
)

// ---- color math (sRGB hex only: every value a preset sets for these tokens is one) ----
const rgb = (hex: string) => {
  assert.match(hex, /^#[0-9a-f]{6}$/i, `${hex} is not a #rrggbb hex`)
  return [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255) as [number, number, number]
}
const linear = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)
const luminance = (hex: string) => { const [r, g, b] = rgb(hex).map(linear) as [number, number, number]; return 0.2126 * r + 0.7152 * g + 0.0722 * b }
const contrast = (a: string, b: string) => { const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number]; return (hi + 0.05) / (lo + 0.05) }
const oklab = (hex: string) => {
  const [r, g, b] = rgb(hex).map(linear) as [number, number, number]
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b)
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b)
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b)
  return [0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s, 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s, 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s]
}
const deltaE = (a: string, b: string) => { const [p, q] = [oklab(a), oklab(b)]; return Math.hypot(p[0]! - q[0]!, p[1]! - q[1]!, p[2]! - q[2]!) }

/** A band's color as it lands on `surface`: theme.css spells dark's as `rgb(r g b / a)` over the canvas. */
const over = (band: string, surface: string) => {
  const m = band.match(/^rgb\((\d+) (\d+) (\d+) \/ ([\d.]+)\)$/)
  if (!m) return band
  const [r, g, b, a] = m.slice(1).map(Number) as [number, number, number, number]
  const base = rgb(surface).map((c) => c * 255)
  return `#${[r, g, b].map((c, i) => Math.round(c * a + base[i]! * (1 - a)).toString(16).padStart(2, "0")).join("")}`
}

const SURFACES = ["bg", "panel", "panel-2", "elevated"]
const CODE_INKS = ["code-kw", "code-fn", "code-num", "code-str", "code-type", "code-com", "code-tag", "code-punct", "code-base", "code-add", "code-del"]
const GITHUB_MARKS = ["gh-fg-success", "gh-fg-danger", "gh-fg-done", "gh-fg-attention", "gh-fg-accent", "gh-fg-neutral"]
const DIFF_BANDS = ["code-add-bg", "code-del-bg"]
const NAMED = ["live", "shell", "watch", "danger"]
const OTHER_STATUS = ["attention", "blocked", "success", "planning", "planned", "active-status", "dismissed", "permission-edit", "permission-plan"]

/** Every surface a palette fills. In dark, none may glare. `question` is an alias of panel-2 there. */
const FILLS = [...SURFACES, "inset", "user-bubble"]

/** What a dark palette gets wrong as a dark one, beside the floors every palette meets. */
function glare(vars: Record<string, string>): string[] {
  const v = (name: string) => vars[`--frizz-${name}`]!
  const out = FILLS.filter((s) => luminance(v(s)) > 0.05).map((s) => `${s} is bright: ${luminance(v(s)).toFixed(3)} > 0.05`)
  const lift = contrast(v("user-bubble"), v("panel"))
  if (lift < 1.2) out.push(`user-bubble on panel: ${lift.toFixed(2)} < 1.2`)
  if (luminance(v("primary")) > 0.1) out.push(`primary is bright: ${luminance(v("primary")).toFixed(3)} > 0.1`)
  for (const s of ["bg", "panel", "elevated"]) {
    const edge = contrast(v("primary"), v(s))
    if (edge < 1.8) out.push(`primary on ${s}: ${edge.toFixed(2)} < 1.8`)
  }
  return out
}

/** Every floor in the header, as a list of the ones a palette misses. `vars` are its resolved hexes. */
function violations(vars: Record<string, string>): string[] {
  const v = (name: string) => vars[`--frizz-${name}`]!
  const out: string[] = []
  const floor = (what: string, ratio: number, min: number) => { if (!(ratio >= min)) out.push(`${what}: ${ratio.toFixed(2)} < ${min}`) }
  for (const s of SURFACES) {
    floor(`fg on ${s}`, contrast(v("fg"), v(s)), 7)
    floor(`muted on ${s}`, contrast(v("muted"), v(s)), 4.5)
  }
  for (const s of ["bg", "panel"]) {
    floor(`faint on ${s}`, contrast(v("faint"), v(s)), 3)
    floor(`accent on ${s}`, contrast(v("accent"), v(s)), 4.5)
  }
  floor("on-accent on accent-fill", contrast(v("on-accent"), v("accent-fill")), 4.5)
  floor("primary-fg on primary", contrast(v("primary-fg"), v("primary")), 7)
  floor("user-bubble-fg on user-bubble", contrast(v("user-bubble-fg"), v("user-bubble")), 7)
  for (const mark of [...NAMED, "attention"]) floor(`${mark} on bg`, contrast(v(mark), v("bg")), 3)
  for (const mark of NAMED) floor(`accent vs ${mark} (ΔEok)`, deltaE(v("accent"), v(mark)), 0.1)
  for (const mark of OTHER_STATUS) floor(`accent vs ${mark} (ΔEok)`, deltaE(v("accent"), v(mark)), 0.04)
  const raw = (name: string) => vars[`--${name}`]!
  for (const s of ["bg", "panel"]) {
    for (const ink of CODE_INKS) floor(`${ink} on ${s}`, contrast(raw(ink), v(s)), 4.5)
    for (const mark of GITHUB_MARKS) floor(`${mark} on ${s}`, contrast(raw(mark), v(s)), 3)
    for (const band of DIFF_BANDS) floor(`${band} vs ${s} (ΔEok)`, deltaE(over(raw(band), v(s)), v(s)), 0.02)
  }
  return out
}

/** A preset's variables over the default's, the way the cascade resolves them: the status inks a
 *  preset leaves alone are measured against its canvas, not the default's. */
const resolved = (mode: ThemeMode, overrides: Record<string, string>) => ({ ...DEFAULT[mode], ...overrides })

test("the default palette meets every floor, so the floors are today's app and not a wish", () => {
  for (const mode of ["dark", "light"] as const) assert.deepEqual(violations(DEFAULT[mode]), [], mode)
})

test("every preset meets every floor in both appearances", () => {
  assert.ok(presets.length >= 2, `found ${presets.length} preset modules`)
  for (const preset of presets) for (const mode of ["dark", "light"] as const) {
    assert.deepEqual(violations(resolved(mode, preset.vars[mode])), [], `${preset.id} ${mode}`)
  }
})

test("no dark palette paints a bright surface", () => {
  assert.deepEqual(glare(DEFAULT.dark), [], "default")
  for (const preset of presets) assert.deepEqual(glare(resolved("dark", preset.vars.dark)), [], preset.id)
  assert.equal(glare({ ...DEFAULT.dark, "--frizz-user-bubble": "#d5d7da" }).length, 1, "the off-white bubble is caught")
  assert.ok(glare({ ...DEFAULT.dark, "--frizz-panel": DEFAULT.dark["--frizz-user-bubble"]! }).some((v) => v.startsWith("user-bubble on panel")), "a panel the bubble sinks into is caught, however far bg is")
  assert.equal(glare({ ...DEFAULT.dark, "--frizz-primary": "#e6e7e9" }).length, 1, "the white button is caught")
})

test("the floors catch a preset that breaks them (negative control)", () => {
  const broken = { ...DEFAULT.dark, "--frizz-accent": "#4a9eff", "--frizz-muted": "#3a3d44" }
  const found = violations(broken)
  assert.ok(found.some((v) => v.startsWith("accent vs shell")), found.join("\n"))
  assert.ok(found.some((v) => v.startsWith("muted on bg")), found.join("\n"))
  const nearDanger = { ...DEFAULT.light, "--frizz-accent": "#b02a33" }
  assert.ok(violations(nearDanger).some((v) => v.startsWith("accent vs danger")))
  const swallowsTheBand = { ...DEFAULT.light, "--frizz-bg": "#fdede3" }
  assert.ok(violations(swallowsTheBand).some((v) => v.startsWith("code-del-bg vs bg")), violations(swallowsTheBand).join("\n"))
  const dimsTheCode = { ...DEFAULT.dark, "--frizz-panel": "#3a3d44" }
  assert.ok(violations(dimsTheCode).some((v) => v.startsWith("code-com on panel")), violations(dimsTheCode).join("\n"))
})

test("a preset overrides only the palette's own variables, and never a status, code or GitHub ink", () => {
  const known = new Set([...Object.keys(DEFAULT.dark), ...Object.keys(DEFAULT.light)])
  const meaning = /^--(frizz-(live|shell|watch|idle|danger|attention|success|planning|planned|active-status|blocked|dismissed|permission|callout|comment|brand)|code-|gh-|viz-)/
  for (const preset of presets) for (const mode of ["dark", "light"] as const) for (const name of Object.keys(preset.vars[mode])) {
    assert.ok(known.has(name), `${preset.id} ${mode} sets ${name}, which theme.css does not define`)
    assert.doesNotMatch(name, meaning, `${preset.id} ${mode} recolors ${name}, a color that carries meaning`)
  }
})

test("each preset's stylesheet outranks theme.css and paints index.html's canvas", () => {
  for (const preset of presets) {
    assert.match(preset.css, /^html:root\[data-theme="dark"\]\{color-scheme:dark;/)
    assert.match(preset.css, /\nhtml:root\[data-theme="light"\]\{color-scheme:light;/)
    assert.match(preset.css, /html:root\[data-theme\] body\{background:var\(--frizz-bg\)\}/)
    assert.equal(preset.canvas.dark, preset.vars.dark["--frizz-bg"])
    assert.equal(preset.canvas.light, preset.vars.light["--frizz-bg"])
    assert.doesNotMatch(preset.css, /[<]/, "the stylesheet is replayed as text into a <style>")
  }
})

test("the catalog in the entry names every preset module, and its swatches are the module's colors", () => {
  const catalog = new Map<string, (typeof THEME_PRESETS)[number]>(THEME_PRESETS.map((p) => [p.id, p]))
  assert.deepEqual([...catalog.keys()].filter((id) => id !== "default").sort(), presets.map((p) => p.id).sort())
  const runtime = readFileSync(new URL("./themePresetRuntime.ts", import.meta.url), "utf8")
  for (const preset of presets) {
    assert.match(runtime, new RegExp(`import\\("\\./themePresets/${preset.id}\\.ts"\\)`), `${preset.id} is loaded with import()`)
    const swatch = catalog.get(preset.id)!.swatch
    for (const mode of ["dark", "light"] as const) {
      const v = preset.vars[mode]
      assert.deepEqual([...swatch[mode]], [v["--frizz-bg"], v["--frizz-fg"], v["--frizz-accent"]], `${preset.id} ${mode} swatch`)
    }
  }
  const d = catalog.get("default")!.swatch
  for (const mode of ["dark", "light"] as const) {
    assert.deepEqual([...d[mode]], [DEFAULT[mode]["--frizz-bg"], DEFAULT[mode]["--frizz-fg"], DEFAULT[mode]["--frizz-accent"]], `default ${mode} swatch`)
  }
})
