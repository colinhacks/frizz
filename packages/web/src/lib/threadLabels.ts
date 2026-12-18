import { useCallback, useEffect, useMemo } from "react"
import { useSnapshot } from "valtio"
import type { CSSProperties } from "react"
import { keepPreviousData, useQuery } from "@tanstack/react-query"
import type { BoardLabel, ThreadView } from "@frizz/shared"
import { rpc } from "../api/rpc.ts"
import { useBoardLabels } from "../hooks.ts"
import { labelFilter, orderedLabels } from "./labelFilter.ts"

// THREAD LABELS in the browser (shared thread-labels.ts has what a label is). Two things live here: the
// color a label wears, and the sidebar's label filter.
//
// A LABEL'S COLOR IS ITS NAME'S. There is no catalog to pick a color in, so the name is hashed onto one of
// ten hues, the same on every surface, tab and machine. The hue rides `--label-h` on the element, and the
// lightness, chroma and fill strength are the theme's (theme.css `--frizz-label-*`, styles.css
// `.label-dot` / `.label-pill`), so one label reads as one color in dark and light alike.

/** OKLCH hues, spread round the wheel and ordered so neighbors differ: red, teal, amber, violet, green, pink, blue, orange, cyan, purple. */
const HUES = [25, 175, 85, 285, 140, 350, 250, 55, 205, 315] as const

/** FNV-1a over the name's UTF-16 units: stable across engines, and a one-letter change moves the hue. */
function hash(name: string): number {
  let h = 0x811c9dc5
  for (let i = 0; i < name.length; i++) {
    h ^= name.charCodeAt(i)
    h = Math.imul(h, 0x01000193)
  }
  return h >>> 0
}

export function labelHue(name: string): number {
  return HUES[hash(name) % HUES.length]!
}

/**
 * Every label on a board with a hue of its own: its name's, unless a name before it (alphabetically) already
 * holds that one, when it takes the next free hue in HUES' order. Ten hues hashed blind gave two of seven
 * labels the same amber on the first board shot. Past ten labels hues repeat, as they must.
 */
export function boardLabelHues(names: readonly string[]): Map<string, number> {
  const hues = new Map<string, number>()
  const taken = new Set<number>()
  for (const name of [...new Set(names)].sort((a, b) => a.localeCompare(b))) {
    const start = hash(name) % HUES.length
    let pick = start
    for (let step = 0; step < HUES.length && taken.has(pick); step++) pick = (start + step + 1) % HUES.length
    taken.add(pick)
    if (taken.size === HUES.length) taken.clear()
    hues.set(name, HUES[pick]!)
  }
  return hues
}

/** The style that hands a `.label-dot` or `.label-pill` its hue: the board's, or the name's alone for a label the board does not list yet. */
export function useLabelStyle(): (name: string) => CSSProperties {
  const catalog = useBoardLabels()
  const hues = useMemo(() => boardLabelHues(catalog.map((l) => l.name)), [catalog])
  return useCallback((name: string) => ({ "--label-h": String(hues.get(name) ?? labelHue(name)) }) as CSSProperties, [hues])
}

// LABELS ARE AN EXPERIMENT (Settings.threadLabels, 2026-12-09; maintainer): off, which
// is the default, no surface draws a label, the picker or the filter, and an address's `labels=` filters
// nothing. The machine setting is read from the cache entry the Settings drawer saves into, so a flip shows at
// once, and mirrored in this browser so a reload draws the first frame as the last answer did, as the project
// rail's is (lib/projectRail.ts).
const ENABLED_MIRROR_KEY = "frizz-thread-labels"

function readEnabledMirror(): boolean {
  try {
    return localStorage.getItem(ENABLED_MIRROR_KEY) === "on"
  } catch {
    return false
  }
}

/** Whether labels are switched on (Settings › Experiments › Labels). */
export function useLabelsEnabled(): boolean {
  const settings = useQuery({ queryKey: ["settingsGet"], queryFn: () => rpc.settingsGet(), placeholderData: keepPreviousData })
  const on = settings.data?.threadLabels
  useEffect(() => {
    if (on === undefined) return
    try {
      localStorage.setItem(ENABLED_MIRROR_KEY, on ? "on" : "off")
    } catch {
      // storage unavailable: the next load waits for the server's answer
    }
  }, [on])
  return on ?? readEnabledMirror()
}

// THE SIDEBAR'S LABEL FILTER lives in the address (lib/labelFilter.ts): read and set here.

/** The labels this page's rail is filtered to, reactive. None while labels are switched off. */
export function useLabelFilter(): readonly string[] {
  const labels = useSnapshot(labelFilter).labels
  return useLabelsEnabled() ? labels : NO_FILTER
}

const NO_FILTER: readonly string[] = []

/**
 * What a board's label filter control draws (the sidebar's chip, RailViewChips.tsx, and the phone's tag,
 * MobileLabels.tsx): the board's labels and the filter, or nothing while labels are switched off, or while no
 * thread carries one and nothing is filtered, so a board that has never used a label keeps the rail it had.
 */
export function useLabelFilterControl(): { catalog: readonly BoardLabel[]; filter: readonly string[] } | undefined {
  const enabled = useLabelsEnabled()
  const catalog = useBoardLabels()
  const filter = useLabelFilter()
  const shown = enabled && (catalog.length > 0 || filter.length > 0)
  // The same object until one of the three moves, so the memoized chips it is handed skip a board delta.
  return useMemo(() => (shown ? { catalog, filter } : undefined), [shown, catalog, filter])
}

/** Narrow the rail to `labels` (none: every thread). The router writes it into the address. */
export function setLabelFilter(labels: readonly string[]): void {
  labelFilter.labels = orderedLabels(labels)
}

export function toggleLabelFilter(label: string): void {
  const current = labelFilter.labels
  setLabelFilter(current.includes(label) ? current.filter((l) => l !== label) : [...current, label])
}

/** Whether a thread passes the filter: it carries any of `labels`, or `labels` is empty. */
export function passesLabelFilter(t: Pick<ThreadView, "labels">, labels: readonly string[]): boolean {
  if (labels.length === 0) return true
  return t.labels?.some((label) => labels.includes(label)) === true
}

/**
 * `threads` narrowed to the filter, the same array when nothing is filtered (so every memo keyed on it
 * holds). A label the board no longer carries anywhere still filters: the rail then shows nothing under
 * it, and its chip still names it, so the reader can see why and clear it.
 */
export function useLabelFiltered<T extends Pick<ThreadView, "labels">>(threads: readonly T[], labels: readonly string[]): readonly T[] {
  return useMemo(() => (labels.length === 0 ? threads : threads.filter((t) => passesLabelFilter(t, labels))), [threads, labels])
}

/**
 * A drag in a filtered Pinned band moves the rows it shows among the slots they hold, and leaves every pin the
 * filter hides where it was: `order` is the band's whole order, `shown` the shown rows in their new order.
 */
export function dealShownOrder(order: readonly string[], shown: readonly string[]): string[] {
  const moved = new Set(shown)
  let next = 0
  return order.map((id) => (moved.has(id) ? shown[next++]! : id))
}
