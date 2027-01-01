import { useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties } from "react"
import { QueryClientContext } from "@tanstack/react-query"
import { Plus, Tag, X } from "lucide-react"
import { normalizeThreadLabel, sortThreadLabels, threadLabelProblem, type ThreadView } from "@frizz/shared"
import { rpc } from "../api/rpc.ts"
import { useBoardLabels } from "../hooks.ts"
import { HEADER_ICON_CLASS } from "../lib/headerIcon.ts"
import { createListeners } from "../lib/listeners.ts"
import { useLabelsEnabled, useLabelStyle } from "../lib/threadLabels.ts"
import { showToast } from "../store.ts"
import { NO_AUTOFILL } from "../lib/autofill.ts"
import { Tooltip } from "./Tooltip.tsx"
import { Checkbox } from "./ui/Checkbox.tsx"
import { Popover, PopoverContent, PopoverTrigger } from "./ui/Popover.tsx"

// A THREAD'S LABELS on its own surfaces (shared thread-labels.ts has what a label is): the pills under its
// title, in the header every surface draws (ChatView ThreadHeader), and the tag in its action strip that
// opens the picker. The picker is GitHub's: type to narrow the board's labels, click one to put it on or
// take it off, and Enter on a name nobody has used yet creates it on this thread.

/**
 * One label as a pill: its name on a wash of its color, and with `onRemove` a × after the name that takes it off.
 *
 * The name's line is the pill's height, not `leading-none`: `truncate` clips at the line box, and on an 11px one it
 * cut the tail off every g and p.
 */
export function LabelPill({ name, className = "", onRemove }: { name: string; className?: string; onRemove?: () => void }) {
  const labelStyle = useLabelStyle()
  return (
    <span
      data-label-pill={name}
      className={`label-pill inline-flex h-[17px] max-w-full shrink-0 items-center rounded-full pl-[7px] text-[11px] font-medium leading-[17px] ${onRemove ? "" : "pr-[7px]"} ${className}`}
      style={labelStyle(name)}
    >
      <span className="truncate">{name}</span>
      {onRemove ? (
        <button
          type="button"
          aria-label={`Remove ${name}`}
          data-label-remove={name}
          // Never takes the focus: the prompt box keeps its caret.
          onMouseDown={(e) => e.preventDefault()}
          onClick={onRemove}
          // Its target runs 2px past the pill above, below and after it, half the gap to the next pill.
          className="icon-focus-outline relative flex h-full w-[18px] shrink-0 items-center justify-center rounded-full opacity-60 outline-none transition-opacity before:absolute before:-inset-y-0.5 before:left-0 before:-right-0.5 hover:opacity-100 focus-visible:opacity-100"
        >
          {/* Measured at dsf 8, sans: half a pixel down puts its ink 0.1px off the name's cap band, and 6.6px after the name. */}
          <X aria-hidden size={10} strokeWidth={2.5} className="translate-y-[0.5px]" />
        </button>
      ) : null}
    </span>
  )
}

/**
 * How many whole pills from `widths` fit inside `available` px with `gap` px between pills; if not all
 * fit, reserve room for a trailing `+N` pill of width `moreWidth` so no trailing pill is ever sliced in half.
 */
export function fitLabelPillCount(widths: readonly number[], available: number, gap: number, moreWidth: number): number {
  const n = widths.length
  if (n === 0 || available <= 0) return n
  let total = 0
  for (let i = 0; i < n; i++) total += widths[i]! + (i > 0 ? gap : 0)
  if (total <= available + 0.5) return n
  if (n === 1) return 1
  let used = 0
  let fit = 0
  for (let i = 0; i < n - 1; i++) {
    const nextUsed = used + (i > 0 ? gap : 0) + widths[i]!
    if (nextUsed + gap + moreWidth <= available + 0.5) {
      used = nextUsed
      fit = i + 1
    } else {
      break
    }
  }
  return fit
}

const HEADER_PILL_GAP_PX = 4

/** The pills a thread's facts line ends on. Nothing at all for a thread with no labels. */
export function ThreadLabelPills({ thread }: { thread: ThreadView }) {
  const labels = useShownLabels(thread)
  // Labels are an experiment: off, the header draws none (lib/threadLabels.ts useLabelsEnabled).
  const enabled = useLabelsEnabled()
  const labelStyle = useLabelStyle()
  const containerRef = useRef<HTMLSpanElement>(null)
  const probeRef = useRef<HTMLSpanElement>(null)
  const labelsKey = labels.join("\0")
  const [visibleCount, setVisibleCount] = useState(labels.length)

  useLayoutEffect(() => {
    setVisibleCount(labels.length)
  }, [labelsKey, labels.length])

  useLayoutEffect(() => {
    if (!enabled || labels.length === 0) return
    const container = containerRef.current
    const probe = probeRef.current
    if (!container || !probe) return
    const measure = () => {
      const avail = container.clientWidth
      if (avail <= 0) return
      const widths = [...probe.querySelectorAll<HTMLElement>("[data-pill-probe]")].map((el) => el.getBoundingClientRect().width)
      const moreWidth = probe.querySelector<HTMLElement>("[data-more-probe]")?.getBoundingClientRect().width ?? 26
      const next = fitLabelPillCount(widths, avail, HEADER_PILL_GAP_PX, moreWidth)
      setVisibleCount((prev) => (prev === next ? prev : next))
    }
    measure()
    if (typeof ResizeObserver === "undefined") return
    const observer = new ResizeObserver(measure)
    observer.observe(container)
    return () => observer.disconnect()
  }, [enabled, labelsKey, labels.length])

  if (!enabled || labels.length === 0) return null
  const shown = labels.slice(0, visibleCount)
  const hidden = labels.slice(visibleCount)
  return (
    <span
      ref={containerRef}
      data-thread-labels
      className="relative ml-1 flex min-w-0 flex-1 translate-y-px items-center gap-1 overflow-hidden first:ml-0"
    >
      {shown.map((name) => <LabelPill key={name} name={name} className={shown.length === 1 && hidden.length === 0 ? "shrink" : ""} />)}
      {hidden.length > 0 ? (
        <Tooltip label={hidden.join(", ")}>
          <span
            data-thread-labels-more
            className="inline-flex h-[17px] shrink-0 items-center rounded-full border border-border/70 bg-panel-2 px-[6px] text-[10.5px] font-medium leading-none tabular-nums text-muted-75"
          >
            +{hidden.length}
          </span>
        </Tooltip>
      ) : null}
      {/* Hidden full-width probe row inside this overflow-hidden container so every pill's real rendered
          width is measured before deciding how many whole pills fit beside `+N`. */}
      <span
        ref={probeRef}
        aria-hidden
        className="pointer-events-none invisible absolute left-0 top-0 flex items-center gap-1 whitespace-nowrap"
      >
        {labels.map((name) => (
          <span
            key={name}
            data-pill-probe
            className="label-pill inline-flex h-[17px] shrink-0 items-center rounded-full px-[7px] text-[11px] font-medium leading-none"
            style={labelStyle(name)}
          >
            {name}
          </span>
        ))}
        <span
          data-more-probe
          className="inline-flex h-[17px] shrink-0 items-center rounded-full border border-border/70 bg-panel-2 px-[6px] text-[10.5px] font-medium leading-none tabular-nums"
        >
          +{labels.length}
        </span>
      </span>
    </span>
  )
}

// WHAT A CLICK JUST CHANGED, drawn before the board carries it back, so a check lands at the click. Keyed by
// thread, outside React, so the pills under the title and the picker beside them agree on it.
const optimistic = new Map<string, Map<string, boolean>>()
const changes = createListeners()
let version = 0
function noteOptimistic(slug: string, name: string, on: boolean | null): void {
  const forThread = optimistic.get(slug) ?? new Map<string, boolean>()
  if (on === null) forThread.delete(name)
  else forThread.set(name, on)
  if (forThread.size) optimistic.set(slug, forThread)
  else optimistic.delete(slug)
  version++
  changes.notify()
}

const readVersion = () => version

/** The thread's labels with this page's own clicks folded in, until the board catches up with each. */
export function useShownLabels(thread: ThreadView | undefined): string[] {
  useSyncExternalStore(changes.subscribe, readVersion, readVersion)
  const board = thread?.labels ?? []
  const pending = thread && optimistic.get(thread.id)
  // A pending click the board now agrees with is settled: drop it, so a later change from elsewhere shows.
  useEffect(() => {
    if (!thread || !pending) return
    for (const [name, on] of pending) if (board.includes(name) === on) noteOptimistic(thread.id, name, null)
  })
  if (!pending) return board
  const shown = new Set(board)
  for (const [name, on] of pending) {
    if (on) shown.add(name)
    else shown.delete(name)
  }
  return sortThreadLabels(shown)
}

/** Put a label on a thread or take it off, drawn at once and undone with a toast if the server refuses. */
export async function editThreadLabel(thread: ThreadView, name: string, on: boolean): Promise<void> {
  noteOptimistic(thread.id, name, on)
  try {
    await rpc.editThreadLabels({ slug: thread.id, ...(on ? { add: [name] } : { remove: [name] }) })
  } catch (err) {
    noteOptimistic(thread.id, name, null)
    showToast(`Could not ${on ? "add" : "remove"} the label: ${err instanceof Error ? err.message : String(err)}`)
  }
}

/** The tag in a thread's action strip, and the picker it opens. Drawn on every thread Frizz runs, while labels are on. */
export function LabelPickerButton({ thread }: { thread: ThreadView }) {
  const [open, setOpen] = useState(false)
  const enabled = useLabelsEnabled()
  if (!enabled) return null
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <Tooltip label="Labels">
        <PopoverTrigger asChild>
          <button
            type="button"
            aria-label="Labels"
            data-label-picker-trigger
            onMouseDown={(e) => e.preventDefault()}
            className={`${HEADER_ICON_CLASS} data-[state=open]:bg-hover-strong data-[state=open]:text-fg`}
          >
            <Tag size={14} strokeWidth={2} />
          </button>
        </PopoverTrigger>
      </Tooltip>
      <PopoverContent side="bottom" align="end" sideOffset={6} className="w-[248px] p-1.5" data-label-picker>
        {open ? <LabelPicker thread={thread} /> : null}
      </PopoverContent>
    </Popover>
  )
}

/** A label menu's row, the sidebar filter's (RailViewChips.tsx) and the header picker's: a checkbox, the label's dot, its name. */
export const LABEL_ROW =
  "group flex w-full cursor-pointer items-center gap-2 rounded px-1.5 py-1 text-left text-[12.5px] leading-5 outline-none hover:bg-panel-2 hover:text-fg data-[highlighted]:bg-panel-2 data-[highlighted]:text-fg focus-visible:bg-panel-2"

// A LABEL ROW'S MARKS, calibrated on real lowercase labels (normalizeThreadLabel enforces lowercase everywhere):
// whole-pixel `leading-5` gives 28px rows so every row snaps identically. On one `gap-2` the dot stood 8.6px
// of ink from its name and 8.0px from the checkbox, reading as a third thing between them, so it takes 2px
// back from its name (`-mr-0.5`) and reads as the name's.

/** A label row's checkbox. */
export function LabelRowCheck({ checked }: { checked: boolean }) {
  return <Checkbox checked={checked} />
}

/** The label's color, between a menu row's checkbox and its name. */
export function LabelRowDot({ name, labelStyle }: { name: string; labelStyle: (name: string) => CSSProperties }) {
  return <span aria-hidden className="label-dot -mr-0.5 h-2 w-2 shrink-0 translate-y-[0.5px] rounded-full" style={labelStyle(name)} />
}

/**
 * WHAT A LABEL PICKER LISTS, the header's (LabelPicker) and a phone's (MobileLabels.tsx): the board's labels,
 * this thread's own first so what it carries is always in reach, narrowed by what is typed, and whether what
 * is typed names a label nobody has used yet. A label only this thread carries, just added, is listed before
 * the board has it. `commit` is Enter: it puts on, takes off or creates the label typed.
 */
export function useLabelChoices(thread: ThreadView) {
  const catalog = useBoardLabels()
  const on = useShownLabels(thread)
  const [query, setQuery] = useState("")
  const typed = normalizeThreadLabel(query)
  const names = useMemo(() => {
    const all = sortThreadLabels([...on, ...catalog.map((l) => l.name)])
    const ranked = [...all.filter((n) => on.includes(n)), ...all.filter((n) => !on.includes(n))]
    const needle = query.trim().toLowerCase()
    return needle ? ranked.filter((n) => n.includes(needle)) : ranked
  }, [catalog, on, query])
  const creates = typed !== null && !names.includes(typed)
  const commit = () => {
    if (!query.trim()) return
    if (typed === null) {
      showToast(`Not a label: ${threadLabelProblem(query)}`)
      return
    }
    void editThreadLabel(thread, typed, !on.includes(typed))
    setQuery("")
  }
  return { on, names, query, setQuery, typed, creates, commit }
}

function LabelPicker({ thread }: { thread: ThreadView }) {
  const labelStyle = useLabelStyle()
  const { on, names, query, setQuery, typed, creates, commit } = useLabelChoices(thread)
  const input = useRef<HTMLInputElement>(null)
  useEffect(() => input.current?.focus(), [])
  return (
    // A form, so Enter in the one-line box submits it: it adds or creates the label typed.
    <form
      className="flex flex-col"
      onSubmit={(e) => {
        e.preventDefault()
        commit()
      }}
    >
      <input
        ref={input}
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        placeholder="Filter or create a label"
        aria-label="Filter or create a label"
        data-label-picker-input
        spellCheck={false}
        {...NO_AUTOFILL}
        className="mb-1.5 h-7 w-full rounded-md border border-border/70 bg-transparent px-1.5 pb-px text-[12.5px] leading-5 text-fg outline-none placeholder:text-muted-60 focus:border-fg/30"
      />
      <div data-scroll-view="one" className="max-h-[260px] overflow-y-auto scrollbar-none">
        {names.map((name) => {
          const checked = on.includes(name)
          return (
            <button
              key={name}
              type="button"
              role="menuitemcheckbox"
              aria-checked={checked}
              data-label-picker-option={name}
              onClick={() => void editThreadLabel(thread, name, !checked)}
              className={`${LABEL_ROW} ${checked ? "text-fg" : "text-fg/80"}`}
            >
              <LabelRowCheck checked={checked} />
              <LabelRowDot name={name} labelStyle={labelStyle} />
              <span className="min-w-0 flex-1 truncate">{name}</span>
            </button>
          )
        })}
        {creates && typed !== null ? (
          <button
            type="button"
            data-label-picker-create
            onClick={commit}
            className={`${LABEL_ROW} text-fg/80`}
          >
            <span className="flex w-[15px] shrink-0 items-center justify-center text-muted-70">
              <Plus aria-hidden size={13} />
            </span>
            <span className="flex min-w-0 flex-1 items-center gap-1.5">
              <span className="shrink-0">Create</span>
              <LabelPill name={typed} className="shrink translate-y-[0.5px]" />
            </span>
          </button>
        ) : null}
      </div>
    </form>
  )
}

/** Right-edge label dot stack for a desktop sidebar thread row. Yields on hover beside RestedAge. */
export function RailLabelDots({ thread, yieldsToActions }: { thread: ThreadView; yieldsToActions?: boolean }) {
  const hasQueryClient = useContext(QueryClientContext) != null
  if (!hasQueryClient) return null
  return <RailLabelDotsInner thread={thread} yieldsToActions={yieldsToActions} />
}

function RailLabelDotsInner({ thread, yieldsToActions }: { thread: ThreadView; yieldsToActions?: boolean }) {
  const enabled = useLabelsEnabled()
  const labels = useShownLabels(thread)
  const labelStyle = useLabelStyle()
  if (!enabled || labels.length === 0) return null
  return (
    <span
      data-rail-label-dots
      className={`flex shrink-0 items-center ${yieldsToActions ? "transition-opacity group-hover:opacity-0 group-focus-within:opacity-0" : ""}`}
    >
      <LabelDotStack names={labels} labelStyle={labelStyle} dot={7} step={5} gap={1} max={4} />
    </span>
  )
}

/** At most this many dots in a stack; past it, a count. */
const STACK_MAX = 5

/**
 * A FILTER'S FACE: the picked labels' dots, overlapping like a byline's avatars (maintainer 2026-12-08), on the
 * sidebar's chip (RailViewChips.tsx), sidebar rows (RailLabelDots), and the phone board's header (MobileLabels.tsx).
 * The names are in the menu or row hover popover and the control's label. Each dot is drawn over the one before it,
 * and that one has a ring cut out of it round the next, by a mask rather than a border in the background's color,
 * since the chip's fill is translucent and a painted ring would never match what shows through it. `dot` is each
 * dot's diameter, `step` how far right of the last one the next starts, and `gap` the clear ring cut round it.
 */
export function LabelDotStack({ names, labelStyle, dot = 8, step = 6, gap = 1, max = STACK_MAX, className = "", bareEndClass = "" }: {
  names: readonly string[]
  labelStyle: (name: string) => CSSProperties
  dot?: number
  step?: number
  gap?: number
  max?: number
  className?: string
  /** Applied only when every picked label fits as dots (no trailing `+N` counter). */
  bareEndClass?: string
}) {
  const shown = names.slice(0, max)
  const hasMore = names.length > shown.length
  const cut = dot / 2 + gap
  const mask = `radial-gradient(circle at calc(50% + ${step}px) 50%, transparent ${cut}px, #000 ${cut + 0.5}px)`
  const moreSize = dot <= 7 ? "text-[10px]" : dot === 8 ? "text-[11px] -translate-y-[0.5px]" : "text-[12px]"
  return (
    <span className={`flex shrink-0 items-center gap-1 ${className} ${hasMore ? "" : bareEndClass}`} data-label-dot-stack>
      <span className="flex items-center" style={{ width: dot + (shown.length - 1) * step }}>
        {shown.map((name, i) => (
          <span
            key={name}
            aria-hidden
            className="label-dot shrink-0 rounded-full"
            style={{
              ...labelStyle(name),
              width: dot,
              height: dot,
              marginLeft: i === 0 ? 0 : step - dot,
              ...(i < shown.length - 1 ? { maskImage: mask, WebkitMaskImage: mask } : null),
            }}
          />
        ))}
      </span>
      {hasMore ? <span className={`-mr-[1.5px] leading-none tabular-nums text-muted-70 ${moreSize}`}>+{names.length - shown.length}</span> : null}
    </span>
  )
}
