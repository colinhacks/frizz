// A PALETTE PRESET, COMPILED. Reached only through the preset modules beside it, which lib/themePreset.ts
// loads with `import()`: nobody who keeps the default palette downloads a byte of this.
//
// A preset overrides `--frizz-*` variables and nothing else. theme.css maps every `--color-*` utility to
// one of those, so the whole app follows without a component knowing presets exist. What a preset does
// NOT override is as deliberate as what it does: the status set (live, shell, watch, danger, attention…),
// the code and terminal inks, Primer's GitHub marks and the logo's gold all carry meaning, and they were
// fitted against the default canvases with room to spare on each preset's (themePresets.guard.test.ts
// holds every preset to that). A preset changes the room, not the signs on the wall.
//
// Each preset writes the surface, text and border ladder and its accent. Everything theme.css derives
// from those in one appearance but spells as a literal in the other (light's focus ring, its flattened
// muted steps, the selection wash) is derived here, so a preset cannot leave a default gray or the
// default blue behind on one of them.

export type ThemeMode = "dark" | "light"

/** The tokens a preset chooses, per appearance. Every value is a `#rrggbb` hex. */
export interface PresetPalette {
  bg: string
  panel: string
  panel2: string
  elevated: string
  inset: string
  border: string
  borderStrong: string
  fg: string
  muted: string
  faint: string
  accent: string
  /** Text and marks drawn ON the accent fill. */
  onAccent: string
  /** The solid button (Done, Send, Answer): the ink itself in light, a raised gray in dark. */
  primary: string
  primaryFg: string
  userBubble: string
  userBubbleFg: string
  controlBorder: string
  controlStrong: string
  scrollbar: string
  scrollbarHover: string
}

export interface CompiledThemePreset {
  id: string
  /** The `--frizz-*` declarations, per appearance, exactly as the stylesheet sets them. */
  vars: Record<ThemeMode, Record<string, string>>
  /** One stylesheet for both appearances, which index.html replays from storage before first paint. */
  css: string
  /** The page canvas per appearance: the browser chrome's `theme-color` follows it. */
  canvas: Record<ThemeMode, string>
}

function common(p: PresetPalette): Record<string, string> {
  return {
    "--frizz-bg": p.bg,
    "--frizz-panel": p.panel,
    "--frizz-panel-2": p.panel2,
    "--frizz-elevated": p.elevated,
    "--frizz-inset": p.inset,
    "--frizz-border": p.border,
    "--frizz-border-strong": p.borderStrong,
    "--frizz-fg": p.fg,
    "--frizz-muted": p.muted,
    "--frizz-faint": p.faint,
    "--frizz-accent": p.accent,
    "--frizz-accent-fill": p.accent,
    "--frizz-on-accent": p.onAccent,
    "--frizz-primary": p.primary,
    "--frizz-primary-fg": p.primaryFg,
    "--frizz-user-bubble": p.userBubble,
    "--frizz-user-bubble-fg": p.userBubbleFg,
    "--frizz-control-border": p.controlBorder,
    "--frizz-control-strong": p.controlStrong,
    "--frizz-scrollbar": p.scrollbar,
    "--frizz-scrollbar-hover": p.scrollbarHover,
  }
}

// Dark derives its muted steps, selection and question surfaces from the variables above already
// (theme.css); only the two literals that spell the default gold need restating.
function dark(p: PresetPalette): Record<string, string> {
  return {
    ...common(p),
    "--frizz-focus": `color-mix(in srgb, ${p.accent} 45%, transparent)`,
    "--input-focus": `color-mix(in oklab, ${p.accent} 60%, transparent)`,
  }
}

// Light spells most of its secondary inks as literals, for contrast (theme.css: "light secondary ink is
// opaque"). Each is restated from the preset's own ladder in the same shape: the muted steps flatten to
// faint (and to muted past 75%, where the default darkens them), the focus inks are the accent.
function light(p: PresetPalette): Record<string, string> {
  const vars: Record<string, string> = {
    ...common(p),
    "--frizz-question": p.panel,
    "--frizz-question-border": p.border,
    "--frizz-selection": `color-mix(in oklab, ${p.accent} 7%, ${p.panel})`,
    "--frizz-selection-border": `color-mix(in oklab, ${p.accent} 70%, ${p.panel})`,
    "--frizz-provisional": p.faint,
    "--frizz-edition": p.faint,
    "--frizz-needs-human": p.accent,
    "--frizz-focus": p.accent,
    "--input-focus": p.accent,
    "--focus-ink-50": p.accent,
    "--focus-ink-60": p.accent,
    "--focus-accent-40": p.accent,
    "--focus-accent-60": p.accent,
  }
  for (let step = 5; step <= 95; step += 5) vars[`--frizz-muted-${step}`] = step <= 75 ? p.faint : p.muted
  return vars
}

function block(selector: string, scheme: ThemeMode, vars: Record<string, string>): string {
  return `${selector}{color-scheme:${scheme};${Object.entries(vars).map(([name, value]) => `${name}:${value}`).join(";")}}`
}

// `html:root[data-theme=…]` outranks theme.css's `:root[data-theme=…]` by one type selector, so the
// preset wins whichever stylesheet the browser happens to read last: index.html's replayed copy lands
// before the bundle's CSS, the lazily inserted one after it. The canvas rule matches index.html's
// pre-paint background to the preset, for the frame before the bundle's stylesheet arrives.
export function definePreset(id: string, palettes: Record<ThemeMode, PresetPalette>): CompiledThemePreset {
  const vars = { dark: dark(palettes.dark), light: light(palettes.light) }
  const css = [
    block('html:root[data-theme="dark"]', "dark", vars.dark),
    block('html:root[data-theme="light"]', "light", vars.light),
    "html:root[data-theme],html:root[data-theme] body{background:var(--frizz-bg)}",
  ].join("\n")
  return { id, vars, css, canvas: { dark: palettes.dark.bg, light: palettes.light.bg } }
}
