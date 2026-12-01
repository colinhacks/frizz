import { useSyncExternalStore } from "react"
import { getThemeSnapshot, subscribeTheme } from "../lib/theme.ts"
import { THEME_PRESETS, getThemePresetSnapshot, setThemePreset, subscribeThemePreset } from "../lib/themePreset.ts"

// Settings → Appearance → Palette (lib/themePreset.ts). One tile per preset, each a miniature of the
// palette in the CURRENT appearance: its canvas, two lines of its text and a dot of its accent. The
// colors come from the catalog's swatches, so drawing the control fetches no preset chunk; only
// choosing one does. The same control on the desktop sheet and the phone page (`touch`: taller hit area).
export function PalettePicker({ touch = false }: { touch?: boolean }) {
  const preset = useSyncExternalStore(subscribeThemePreset, getThemePresetSnapshot, getThemePresetSnapshot)
  const { resolved } = useSyncExternalStore(subscribeTheme, getThemeSnapshot, getThemeSnapshot)
  return (
    <div role="radiogroup" aria-label="Palette" data-palette-picker className="grid grid-cols-4 gap-2">
      {THEME_PRESETS.map((p) => {
        const [bg, fg, accent] = p.swatch[resolved]
        const on = preset.selected === p.id
        return (
          <button
            key={p.id}
            type="button"
            role="radio"
            aria-checked={on}
            data-palette={p.id}
            onClick={() => setThemePreset(p.id)}
            className={`group flex min-w-0 flex-col items-stretch gap-1.5 rounded-lg text-left outline-none ${touch ? "pb-1" : ""}`}
          >
            <span
              aria-hidden
              style={{ background: bg }}
              className={`relative flex flex-col justify-center gap-[5px] overflow-hidden rounded-md px-2.5 ${touch ? "h-12" : "h-10"} ${
                on ? "ring-2 ring-fg" : "ring-1 ring-border group-hover:ring-border-strong"
              } group-focus-visible:ring-2 group-focus-visible:ring-accent`}
            >
              <span className="flex items-center gap-1.5">
                <span className="size-[6px] shrink-0 rounded-full" style={{ background: accent }} />
                <span className="h-[3px] w-3/5 rounded-full" style={{ background: fg }} />
              </span>
              <span className="ml-[12px] h-[3px] w-2/5 rounded-full opacity-55" style={{ background: fg }} />
            </span>
            <span className={`truncate text-[12px] leading-4 ${on ? "font-medium text-fg" : "text-muted group-hover:text-fg"}`}>{p.label}</span>
          </button>
        )
      })}
    </div>
  )
}
