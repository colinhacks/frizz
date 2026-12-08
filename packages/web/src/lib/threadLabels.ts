import { useCallback, useMemo } from "react"
import { proxy, useSnapshot } from "valtio"
import type { CSSProperties } from "react"
import type { ThreadView } from "@frizz/shared"
import { useBoardLabels } from "../hooks.ts"
import { bandScope } from "./sidebarBands.ts"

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

// THE SIDEBAR'S LABEL FILTER: the labels the rail is narrowed to, remembered per project like the band
// folds (lib/sidebarBands.ts), so each board keeps its own. A thread is shown when it carries ANY of them:
// picking "bug" and "ui" shows both kinds of work, which is what narrowing a sidebar is for. An empty
// filter shows everything.

const PREFIX = "frizz.labelFilter.v1:"
const live = proxy<Record<string, string[]>>({})
// Read once per scope, so the array a render gets back is the same one every time and the memos keyed on it hold.
const read = new Map<string, string[]>()

function stored(scope: string): string[] {
  let labels = read.get(scope)
  if (!labels) {
    labels = []
    try {
      const raw = typeof localStorage === "undefined" ? null : localStorage.getItem(PREFIX + scope)
      const parsed = raw ? (JSON.parse(raw) as unknown) : []
      if (Array.isArray(parsed)) labels = parsed.filter((v): v is string => typeof v === "string")
    } catch {
      // Unreadable: no filter.
    }
    read.set(scope, labels)
  }
  return labels
}

/** The labels this page's rail is filtered to, reactive. */
export function useLabelFilter(scope: string = bandScope()): readonly string[] {
  const snap = useSnapshot(live)
  return snap[scope] ?? stored(scope)
}

export function setLabelFilter(labels: readonly string[], scope: string = bandScope()): void {
  const next = [...new Set(labels)].sort((a, b) => a.localeCompare(b))
  live[scope] = next
  try {
    if (next.length === 0) localStorage.removeItem(PREFIX + scope)
    else localStorage.setItem(PREFIX + scope, JSON.stringify(next))
  } catch {
    // Private mode: the filter holds for this page alone.
  }
}

export function toggleLabelFilter(label: string, scope: string = bandScope()): void {
  const current = live[scope] ?? stored(scope)
  setLabelFilter(current.includes(label) ? current.filter((l) => l !== label) : [...current, label], scope)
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
