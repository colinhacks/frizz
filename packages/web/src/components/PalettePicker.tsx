import { useRef, useSyncExternalStore, type KeyboardEvent } from "react"
import { getThemeSnapshot, subscribeTheme } from "../lib/theme.ts"
import { THEME_PRESETS, getThemePresetSnapshot, setThemePreset, subscribeThemePreset } from "../lib/themePreset.ts"

// Settings → Appearance → Palette (lib/themePreset.ts). One tile per preset, each a miniature of the
// palette in the CURRENT appearance: its canvas, two lines of its text and a dot of its accent. The
// colors come from the catalog's swatches, so drawing the control fetches no preset chunk; only
// choosing one does. The same control on the desktop sheet and the phone page (`touch`: taller tiles, and
// the 13px of the phone's theme segments).
//
// The rings are INSET, so a tile's ink edge is its box edge whatever its state: with outset rings the
// selected tile's 2px ring ate into the 8px gap and the strip read 5/6/6px of ink between tiles,
// shifting with the selection (scripts/ink-gaps.mjs, dsf 4, 2026-12-01). Inset, every gap is the 8px
// the grid sets, and each label's left edge sits on its tile's. The label hangs 4px under its tile: with
// the 16px line's half-leading that is 7.5px of air to its cap top (9.5px at the 6px it started on read
// as a caption floating free), under the 8px between tiles, so a name groups with its own tile. A name
// wraps rather than truncating: on a phone's settings page a tile is 75px at 393px wide (70.5px at 375px),
// and "High contrast" is 82px of 13px text.
//
// Keyboard: one Tab stop, the chosen tile; the arrows, Home and End move the choice, as the Theme segments
// in the row above do (ui/SegmentedControl) and a native radio group does. Each tile was a Tab stop of its
// own with no arrows until 2026-12-02, so the two radio groups in one card answered the keys differently.
export function PalettePicker({ touch = false }: { touch?: boolean }) {
  const preset = useSyncExternalStore(subscribeThemePreset, getThemePresetSnapshot, getThemePresetSnapshot)
  const { resolved } = useSyncExternalStore(subscribeTheme, getThemeSnapshot, getThemeSnapshot)
  const groupRef = useRef<HTMLDivElement>(null)
  const chosen = THEME_PRESETS.findIndex((p) => p.id === preset.selected)
  const move = (event: KeyboardEvent<HTMLButtonElement>, from: number) => {
    const last = THEME_PRESETS.length - 1
    const next =
      event.key === "ArrowRight" || event.key === "ArrowDown" ? (from === last ? 0 : from + 1)
      : event.key === "ArrowLeft" || event.key === "ArrowUp" ? (from === 0 ? last : from - 1)
      : event.key === "Home" ? 0
      : event.key === "End" ? last
      : -1
    if (next < 0) return
    event.preventDefault()
    setThemePreset(THEME_PRESETS[next]!.id)
    groupRef.current?.querySelectorAll<HTMLElement>("[data-palette]")[next]?.focus()
  }
  return (
    <div ref={groupRef} role="radiogroup" aria-label="Palette" data-palette-picker className="grid grid-cols-4 gap-2">
      {THEME_PRESETS.map((p, i) => {
        const [bg, fg, accent] = p.swatch[resolved]
        const on = preset.selected === p.id
        return (
          <button
            key={p.id}
            type="button"
            role="radio"
            aria-checked={on}
            tabIndex={on || (chosen < 0 && i === 0) ? 0 : -1}
            data-palette={p.id}
            onClick={() => setThemePreset(p.id)}
            onKeyDown={(event) => move(event, i)}
            className={`group flex min-w-0 flex-col items-stretch gap-1 rounded-lg text-left outline-none ${touch ? "pb-1" : ""}`}
          >
            <span
              aria-hidden
              style={{ background: bg }}
              className={`relative flex flex-col justify-center gap-[5px] overflow-hidden rounded-md px-2.5 ${touch ? "h-12" : "h-10"} ${
                on ? "inset-ring-2 inset-ring-fg" : "inset-ring inset-ring-border group-hover:inset-ring-border-strong"
              } group-focus-visible:inset-ring-2 group-focus-visible:inset-ring-accent`}
            >
              <span className="flex items-center gap-1.5">
                <span className="size-[6px] shrink-0 rounded-full" style={{ background: accent }} />
                <span className="h-[3px] w-3/5 rounded-full" style={{ background: fg }} />
              </span>
              <span className="ml-[12px] h-[3px] w-2/5 rounded-full opacity-55" style={{ background: fg }} />
            </span>
            <span className={`${touch ? "text-[13px]" : "text-[12px]"} leading-4 ${on ? "font-medium text-fg" : "text-muted group-hover:text-fg"}`}>{p.label}</span>
          </button>
        )
      })}
    </div>
  )
}
