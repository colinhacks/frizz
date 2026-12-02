import type { KeyboardEvent } from "react"

// A radio group's keys, as a native one answers them: the arrows move the choice to the next or previous
// option, wrapping at either end, and Home and End jump to the first and last. The group is one Tab stop,
// the chosen option (or the first when nothing is chosen), so Tab leaves it rather than walking it.
// ui/SegmentedControl and PalettePicker both use it; each had its own copy until 2026-12-02. A slider
// (ui/StepSlider) is NOT a radio group: it clamps instead of wrapping, and ArrowUp raises the value.

/** The option a key moves the choice to, or -1 for a key the group ignores. */
export function nextRadioIndex(key: string, from: number, count: number): number {
  const last = count - 1
  if (last < 0) return -1
  if (key === "ArrowRight" || key === "ArrowDown") return from >= last ? 0 : from + 1
  if (key === "ArrowLeft" || key === "ArrowUp") return from <= 0 ? last : from - 1
  if (key === "Home") return 0
  if (key === "End") return last
  return -1
}

/** Handles a key on option `from`: picks the option it moves to and focuses it. */
export function onRadioKey(
  event: KeyboardEvent<HTMLElement>,
  from: number,
  options: { count: number; pick: (index: number) => void; focus: (index: number) => void },
) {
  const next = nextRadioIndex(event.key, from, options.count)
  if (next < 0) return
  event.preventDefault()
  options.pick(next)
  options.focus(next)
}

/** The roving tab index: only the chosen option, or the first when nothing is chosen, is a Tab stop. */
export function radioTabIndex(index: number, chosen: number): 0 | -1 {
  return index === chosen || (chosen < 0 && index === 0) ? 0 : -1
}
