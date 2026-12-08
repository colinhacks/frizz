import * as RadixDropdown from "@radix-ui/react-dropdown-menu"
import type { CSSProperties, ReactNode } from "react"
import { useSnapshot } from "valtio"
import { ArrowDownNarrowWide, ArrowDownWideNarrow, Check, ChevronDown, Folders, Rows3, Tag } from "lucide-react"
import type { BoardLabel } from "@frizz/shared"
import type { QueueDirection } from "../groups.ts"
import { prefs } from "../lib/prefs.ts"
import { setLabelFilter, toggleLabelFilter, useLabelStyle } from "../lib/threadLabels.ts"
import { LABEL_ROW, LabelRowCheck, LabelRowDot } from "./ThreadLabels.tsx"
import { setConsoleGroup, type ConsoleGroup } from "../lib/consoleBoard.ts"
import { OPAQUE_PORTAL_SURFACE_CLASS } from "../lib/overlaySurface.ts"

// THE SIDEBAR'S VIEW CHIPS — how the list under the prompt box is arranged, as one short row of chips at
// the top of the rail, above every band: the queue's order whenever there is a queue, and on the Console
// the grouping in front of it. Each chip names its current choice and opens a menu of the others.
//
// Both used to live elsewhere. The order was a Settings field (maintainer 2026-11-03: "I don't care
// about this, so we should just move the queue ordering to be an icon"), and the Console's grouping a
// full-width "By status" | "By project" segmented control. Of six mockups that joined the two
// (queue-controls-mockup-fixture.tsx) the maintainer chose these chips, with one change: "it's weird to
// me that the chips are so far to the left. They're aligned with the prompt box, but not the rails". So
// the bar starts at the rows' own left edge — `pl-5`, past the 20px scroll-marker column, where every
// row's first mark and every project header's square begin — and not at the prompt box's.
//
// The bar is the rail's first item, so it scrolls away with the rows, as the segmented control did
// (maintainer 2026-10-20: "the tab switcher in the sidebar should scroll with the rest of the sidebar").

/**
 * The prompt box's chip (ConsoleProjectChip.tsx DESKTOP_CHIP) — same 26px height, border, type and hover —
 * with a lucide glyph where that chip has its project square. A square fills its box and these glyphs
 * paint ~1.6px inside theirs, so the glyph takes `pl-[3.5px]` and a `-mr-[1.5px]` (ViewChip) to read as
 * the square does. MEASURED 2026-11-03 (sans, both chips side by side on the Console), ink distances:
 *
 *                       border → mark   mark → word   word → chevron   glyph centre vs cap band
 *   project chip            5.00            7.08            8.68                 —
 *   these chips             5.13         7.20 / 6.88    8.38 / 8.33        0.23px low (as the chevron)
 *
 * RE-MEASURE rather than re-guess if the glyphs, the type size or the padding move.
 *
 * No focus ring, like the project chip: Radix hands focus back to the trigger when its menu closes, so a
 * `focus-visible` ring stood round the chip after every pick made with the mouse.
 */
const CHIP =
  "group inline-flex min-w-0 cursor-pointer items-center gap-1.5 rounded-md border border-border/50 bg-transparent py-1 pl-[3.5px] pr-2 text-left text-[12px] leading-4 text-fg/90 outline-none transition-colors hover:bg-hover-strong data-[state=open]:bg-hover-strong"

interface Choice<V extends string> {
  value: V
  label: string
  icon: ReactNode
}

const ORDER_CHOICES: Choice<QueueDirection>[] = [
  { value: "fifo", label: "Oldest first", icon: <ArrowDownNarrowWide size={13} aria-hidden /> },
  { value: "lifo", label: "Newest first", icon: <ArrowDownWideNarrow size={13} aria-hidden /> },
]
const GROUP_CHOICES: Choice<ConsoleGroup>[] = [
  { value: "status", label: "By status", icon: <Rows3 size={13} aria-hidden /> },
  { value: "project", label: "By project", icon: <Folders size={13} aria-hidden /> },
]

/**
 * `group` is the Console's grouping; a project's board passes none, having nothing to group.
 * `queued` is whether the queue holds a row. The order chip arranges the queue and nothing else (Running,
 * Pinned, Snoozed and Done each keep their own order, groups.ts), so with no queue it is a control with
 * nothing under it, and it goes. The Console's grouping chip stays: it also picks which bands are drawn.
 */
export function RailViewChips({ group, queued, labels }: { group?: ConsoleGroup; queued: boolean; labels?: { catalog: readonly BoardLabel[]; filter: readonly string[] } }) {
  const order = useSnapshot(prefs).queueOrder
  if (!group && !queued && !labels) return null
  return (
    <div role="group" aria-label="Arrange the list" data-rail-view-chips className="mb-3 flex min-w-0 shrink-0 items-center gap-1.5 pl-5">
      {group ? <ViewChip kind="group" name="Group" value={group} choices={GROUP_CHOICES} onPick={setConsoleGroup} /> : null}
      {/* THE LABEL FILTER (lib/threadLabels.ts) goes first, so the order chip after it can come and go with the
          queue without moving it. */}
      {labels ? <LabelFilterChip catalog={labels.catalog} filter={labels.filter} /> : null}
      {queued ? <ViewChip kind="order" name="Queue order" value={order} choices={ORDER_CHOICES} onPick={(v) => (prefs.queueOrder = v)} /> : null}
    </div>
  )
}

/**
 * THE SIDEBAR'S LABEL FILTER: a chip that names the labels the rail is narrowed to, and opens a menu that
 * checks any number of them (a thread shows when it carries any one). Every band narrows with it, Pinned
 * through Done. A board draws it once any thread carries a label (Sidebar.tsx), and a board that has never
 * used one keeps the rail it had: nothing above the first band (Sidebar.emptyBands.test.ts).
 */
function LabelFilterChip({ catalog, filter }: { catalog: readonly BoardLabel[]; filter: readonly string[] }) {
  const labelStyle = useLabelStyle()
  // A label the filter still holds after its last thread dropped it stays listed, at 0, so it can be unchecked.
  const listed = [...catalog, ...filter.filter((name) => !catalog.some((l) => l.name === name)).map((name) => ({ name, count: 0 }))]
  const trigger = (
    <button
      type="button"
      aria-label={filter.length ? `Labels: ${filter.join(", ")}` : "Filter by label"}
      data-rail-view-chip="labels"
      data-filtered={filter.length > 0 || undefined}
      className={`${CHIP} data-[filtered]:border-fg/25 data-[filtered]:bg-hover-strong`}
    >
      {/* MEASURED 2026-12-08 (sans, dark and light): lucide's Tag paints nearer its box's edges than the order
          chip's arrows, so it takes no `-mr-[1.5px]` (tag → word 7.0px of ink, as theirs read), and its ink sat
          0.75px below the word's cap band, so it is lifted that much. */}
      <span className="flex shrink-0 items-center text-muted-70">
        <Tag size={13} aria-hidden className="-translate-y-[0.75px]" />
      </span>
      {filter.length === 0 ? <span className="min-w-0 truncate">Labels</span> : <LabelDotStack names={filter} labelStyle={labelStyle} />}
      <ChevronDown aria-hidden size={13} className="-ml-[1.5px] shrink-0 text-fg/65 transition-transform group-data-[state=open]:rotate-180" />
    </button>
  )
  return (
    <RadixDropdown.Root modal={false}>
      <RadixDropdown.Trigger asChild>{trigger}</RadixDropdown.Trigger>
      <RadixDropdown.Portal>
        <RadixDropdown.Content
          align="start"
          side="bottom"
          sideOffset={5}
          collisionPadding={8}
          data-label-filter-menu
          data-scroll-view="one"
          className={`${OPAQUE_PORTAL_SURFACE_CLASS} max-h-[min(420px,var(--radix-dropdown-menu-content-available-height))] min-w-[200px] overflow-y-auto rounded-lg p-1.5`}
        >
          {listed.map((label) => {
            const on = filter.includes(label.name)
            return (
              <RadixDropdown.CheckboxItem
                key={label.name}
                checked={on}
                // Several labels are picked in one visit, so a pick leaves the menu open.
                onSelect={(e) => e.preventDefault()}
                onCheckedChange={() => toggleLabelFilter(label.name)}
                data-label-filter-option={label.name}
                className={`${LABEL_ROW} ${on ? "text-fg" : "text-fg/80"}`}
              >
                <LabelRowCheck checked={on} />
                <LabelRowDot name={label.name} labelStyle={labelStyle} />
                <span className="min-w-0 flex-1 truncate">{label.name}</span>
                <span className="shrink-0 tabular-nums text-[11.5px] text-muted-60">{label.count}</span>
              </RadixDropdown.CheckboxItem>
            )
          })}
          {filter.length > 0 ? (
            <>
              <RadixDropdown.Separator className="mx-1 my-1.5 h-px bg-border/60" />
              <RadixDropdown.Item
                onSelect={() => setLabelFilter([])}
                data-label-filter-clear
                className={`${LABEL_ROW} text-fg/80`}
              >
                <span className="min-w-0 flex-1 truncate">Show every thread</span>
              </RadixDropdown.Item>
            </>
          ) : null}
        </RadixDropdown.Content>
      </RadixDropdown.Portal>
    </RadixDropdown.Root>
  )
}

/** At most this many dots in the stack; past it, a count. */
const STACK_MAX = 5
/** Each dot's diameter, how far right of the last one it starts, and the clear ring cut round the one above it. */
const STACK_DOT = 8
const STACK_STEP = 6
const STACK_GAP = 1

/**
 * THE CHIP'S FILTERED FACE: the picked labels' dots, overlapping like a byline's avatars (maintainer
 * 2026-12-08: "show the dots all like semi-overlapping … how it renders when you have like multiple blog post
 * authors"). The names are in the menu and the chip's label. Each dot is drawn over the one before it, and
 * that one has a ring cut out of it round the next, by a mask rather than a border in the chip's color, since
 * the chip's fill is translucent and a painted ring would never match what shows through it.
 */
function LabelDotStack({ names, labelStyle }: { names: readonly string[]; labelStyle: (name: string) => CSSProperties }) {
  const shown = names.slice(0, STACK_MAX)
  const cut = STACK_DOT / 2 + STACK_GAP
  const mask = `radial-gradient(circle at calc(50% + ${STACK_STEP}px) 50%, transparent ${cut}px, #000 ${cut + 0.5}px)`
  return (
    // MEASURED 2026-12-08 (sans, dark and light): on the chip's `gap-1.5` the stack stands 6.5px of ink from the
    // tag, as the order chip's arrows from their word, and stood 6.6px from the chevron, where the other chips read
    // 8.4 word → chevron, so it takes 1.75px more there (8.6). Its ink centers on the chip, 0.25px below the tag's.
    <span className="mr-[1.75px] flex shrink-0 items-center gap-1" data-label-dot-stack>
      <span className="flex items-center" style={{ width: STACK_DOT + (shown.length - 1) * STACK_STEP }}>
        {shown.map((name, i) => (
          <span
            key={name}
            aria-hidden
            className="label-dot shrink-0 rounded-full"
            style={{
              ...labelStyle(name),
              width: STACK_DOT,
              height: STACK_DOT,
              marginLeft: i === 0 ? 0 : STACK_STEP - STACK_DOT,
              ...(i < shown.length - 1 ? { maskImage: mask, WebkitMaskImage: mask } : null),
            }}
          />
        ))}
      </span>
      {names.length > shown.length ? <span className="text-muted-70">+{names.length - shown.length}</span> : null}
    </span>
  )
}

function ViewChip<V extends string>({
  kind,
  name,
  value,
  choices,
  onPick,
}: {
  kind: "group" | "order"
  name: string
  value: V
  choices: Choice<V>[]
  onPick: (value: V) => void
}) {
  const current = choices.find((c) => c.value === value) ?? choices[0]!
  return (
    <RadixDropdown.Root modal={false}>
      <RadixDropdown.Trigger asChild>
        <button type="button" aria-label={`${name}: ${current.label}`} data-rail-view-chip={kind} className={CHIP}>
          <span className="-mr-[1.5px] flex shrink-0 items-center text-muted-70">{current.icon}</span>
          <span className="min-w-0 truncate">{current.label}</span>
          {/* The prompt box chip's chevron, and its `-ml-[1.5px]` trim (ConsoleProjectChip.tsx). */}
          <ChevronDown aria-hidden size={13} className="-ml-[1.5px] shrink-0 text-fg/65 transition-transform group-data-[state=open]:rotate-180" />
        </button>
      </RadixDropdown.Trigger>
      <RadixDropdown.Portal>
        <RadixDropdown.Content
          align="start"
          side="bottom"
          sideOffset={5}
          collisionPadding={8}
          className={`${OPAQUE_PORTAL_SURFACE_CLASS} min-w-[168px] overflow-hidden rounded-lg p-1.5`}
        >
          {choices.map((c) => (
            <RadixDropdown.Item
              key={c.value}
              onSelect={() => onPick(c.value)}
              data-rail-view-option={c.value}
              className={`flex cursor-pointer items-center gap-2 rounded px-1.5 py-1 text-[12.5px] outline-none data-[highlighted]:bg-panel-2 data-[highlighted]:text-fg ${
                c.value === value ? "text-fg" : "text-fg/80"
              }`}
            >
              <span className="flex w-4 shrink-0 items-center justify-center text-muted-70">{c.icon}</span>
              <span className="min-w-0 flex-1 truncate">{c.label}</span>
              <Check aria-hidden size={13} className={c.value === value ? "shrink-0 text-fg/70" : "invisible shrink-0"} />
            </RadixDropdown.Item>
          ))}
        </RadixDropdown.Content>
      </RadixDropdown.Portal>
    </RadixDropdown.Root>
  )
}
