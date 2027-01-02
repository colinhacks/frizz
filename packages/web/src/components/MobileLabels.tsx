import { useRef, useState, type CSSProperties } from "react"
import { Plus, Tag, X } from "lucide-react"
import type { BoardLabel, ThreadView } from "@frizz/shared"
import { useBackDismiss } from "../lib/backDismiss.ts"
import { SheetPresence } from "../lib/sheetMotion.tsx"
import { setLabelFilter, useLabelFilterControl, useLabelStyle } from "../lib/threadLabels.ts"
import { NO_AUTOFILL } from "../lib/autofill.ts"
import { MobileBottomSheet, SheetPageTitle } from "./MobileBottomSheet.tsx"
import { PHONE_HEADER_HIT_SPLIT, PHONE_HEADER_HIT_Y } from "./PhoneSettingsButton.tsx"
import { editThreadLabel, LabelDotStack, useLabelChoices } from "./ThreadLabels.tsx"
import { Checkbox } from "./ui/Checkbox.tsx"

// LABELS ON A PHONE: the desktop's two label menus as sheets (ThreadLabels.tsx and RailViewChips.tsx are the
// desktop's). A thread's labels are a page of its ⋯ sheet (MobileThreadActionsSheet), and the board's filter
// is a tag in its header that opens a sheet of checkboxes. Both list the same rows: a checkbox in the column
// the sheets' icons take, the label's dot, its name.

// The ⋯ sheet's row (MobileThreadActionsSheet ROW_CLASS): 50px, an 18px inset, 15.5px type.
const PHONE_LABEL_ROW =
  "group flex min-h-[50px] w-full items-center gap-[14px] px-[18px] text-left text-[15.5px] leading-[21px] text-fg outline-none transition-colors active:bg-hover focus-visible:bg-hover"

function PhoneLabelRow({ name, checked, count, onToggle, labelStyle }: {
  name: string
  checked: boolean
  count?: number
  onToggle: () => void
  labelStyle: (name: string) => CSSProperties
}) {
  return (
    <button type="button" role="checkbox" aria-checked={checked} data-phone-label-option={name} onClick={onToggle} className={PHONE_LABEL_ROW}>
      <Checkbox size={19} checked={checked} />
      <span className="flex min-w-0 flex-1 items-center gap-2.5">
        <span aria-hidden className="label-dot h-2.5 w-2.5 shrink-0 translate-y-[0.375px] rounded-full" style={labelStyle(name)} />
        <span className="min-w-0 truncate">{name}</span>
      </span>
      {count !== undefined && <span className="shrink-0 tabular-nums text-[14px] text-muted">{count}</span>}
    </button>
  )
}

/** The ⋯ sheet's Labels row's mark: the thread's labels as the filter's stack of dots. */
export function ThreadLabelDots({ names }: { names: readonly string[] }) {
  const labelStyle = useLabelStyle()
  return names.length ? <LabelDotStack names={names} labelStyle={labelStyle} dot={9} step={7} /> : null
}

/**
 * A THREAD'S LABELS, a page of its ⋯ sheet: the header picker's list (useLabelChoices) as a phone's rows. The
 * field narrows the list, and Return on a name nobody has used yet creates it on this thread. Not focused when
 * the page opens: the list is what most visits want, and the keyboard would cover it.
 */
export function ThreadLabelsPage({ thread, back }: { thread: ThreadView; back: () => void }) {
  const labelStyle = useLabelStyle()
  const { on, names, query, setQuery, typed, creates, commit } = useLabelChoices(thread)
  return (
    // A form, so Return in the one-line field submits it: it puts on, takes off or creates the label typed.
    <form
      data-thread-actions-labels
      onSubmit={(event) => {
        event.preventDefault()
        commit()
      }}
    >
      <SheetPageTitle back={back} count={on.length}>Labels</SheetPageTitle>
      <div className="px-[18px] pb-2">
        <input
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="Filter or create a label"
          aria-label="Filter or create a label"
          data-phone-label-input
          spellCheck={false}
          {...NO_AUTOFILL}
          autoCapitalize="none"
          autoCorrect="off"
          enterKeyHint="done"
          // The sheet, not the drawer under it, owns this Escape (see ThreadSheet's data-claims-escape).
          data-claims-escape
          className="h-11 w-full rounded-lg border border-border bg-bg px-3 text-[16px] text-fg outline-none placeholder:text-muted-60 focus:border-border-strong"
        />
      </div>
      {names.map((name) => {
        const checked = on.includes(name)
        return <PhoneLabelRow key={name} name={name} checked={checked} labelStyle={labelStyle} onToggle={() => void editThreadLabel(thread, name, !checked)} />
      })}
      {creates && typed !== null ? (
        <button type="submit" data-phone-label-create className={PHONE_LABEL_ROW}>
          <span aria-hidden className="flex w-[19px] shrink-0 items-center justify-center text-muted">
            <Plus size={19} />
          </span>
          <span className="flex min-w-0 flex-1 items-center gap-1.5">
            <span className="shrink-0">Create</span>
            <span className="label-pill inline-flex h-[22px] max-w-full min-w-0 translate-y-[0.5px] items-center rounded-full px-2.5 text-[13px] font-medium leading-[22px]" style={labelStyle(typed)}>
              <span className="truncate">{typed}</span>
            </span>
          </span>
        </button>
      ) : null}
    </form>
  )
}

const NO_LABELS: readonly BoardLabel[] = []
const NO_LABELS_PICKED: readonly string[] = []

/**
 * THE PHONE BOARD'S LABEL FILTER: a tag in the header, beside the search, on a board where any thread carries
 * a label (as the sidebar's chip is), followed by the picked labels' dots while the board is narrowed. It opens
 * a sheet of every label on the board with its count.
 */
export function PhoneLabelFilter() {
  const control = useLabelFilterControl()
  const labelStyle = useLabelStyle()
  const [open, setOpen] = useState(false)
  if (!control && !open) return null
  const catalog = control?.catalog ?? NO_LABELS
  const filter = control?.filter ?? NO_LABELS_PICKED
  return (
    <>
      <button
        type="button"
        aria-label={filter.length ? `Labels: ${filter.join(", ")}` : "Filter by label"}
        data-phone-label-filter
        data-filtered={filter.length > 0 || undefined}
        onClick={() => setOpen(true)}
        // MEASURED 2026-12-08 (dsf 8, sans, dark and light): `-mr-[8px]` sets the tag's ink 19.6px from the glass's,
        // as the glass stands from the gear (19.5, the search button's own comment), where the search's `-mr-[9px]`
        // copied here drew 18.6. The dots are all ink and the tag's box has air, so the dots stood 1px nearer the
        // glass than the tag did, and take that back on their right. Tag, dots, glass and gear share one ink
        // center to the 1/8px.
        className={`relative flex h-[44px] min-w-[44px] shrink-0 items-center justify-center gap-1.5 -mr-[8px] rounded-full px-[11.5px] text-fg/85 active:bg-hover-strong ${PHONE_HEADER_HIT_Y} ${PHONE_HEADER_HIT_SPLIT} before:left-0 before:right-[3px]`}
      >
        <Tag size={21} strokeWidth={1.9} />
        {filter.length ? <LabelDotStack names={filter} labelStyle={labelStyle} dot={9} step={7} bareEndClass="mr-[0.75px]" /> : null}
      </button>
      <SheetPresence>{open ? <LabelFilterSheet catalog={catalog} filter={filter} onClose={() => setOpen(false)} /> : null}</SheetPresence>
    </>
  )
}

/**
 * The filter's sheet. The picks are the sheet's own until it closes, and land in the filter then: the filter is
 * in the page's address (lib/labelFilter.ts), and a sheet stands on a history entry of its own
 * (lib/backDismiss.ts), so an address written while it is up would replace that entry, and closing the sheet
 * would leave the unfiltered board one Back behind. Landing after the sheet's Back, the filter rewrites the
 * board's own entry, as the sidebar's chip does.
 */
function LabelFilterSheet({ catalog, filter, onClose }: { catalog: readonly BoardLabel[]; filter: readonly string[]; onClose: () => void }) {
  const labelStyle = useLabelStyle()
  const [picked, setPickedState] = useState<readonly string[]>(filter)
  // Read when the sheet's Back lands, which can be before a render has handed the callback the last pick.
  const pickedRef = useRef(picked)
  const setPicked = (next: readonly string[]) => {
    pickedRef.current = next
    setPickedState(next)
  }
  const dismiss = useBackDismiss(() => {
    setLabelFilter(pickedRef.current)
    onClose()
  })
  // A label the filter still holds after its last thread dropped it stays listed, at 0, so it can be unchecked.
  const listed = [...catalog, ...filter.filter((name) => !catalog.some((l) => l.name === name)).map((name) => ({ name, count: 0 }))]
  const toggle = (name: string) => {
    const now = pickedRef.current
    setPicked(now.includes(name) ? now.filter((l) => l !== name) : [...now, name])
  }
  return (
    <MobileBottomSheet title="Filter by label" onRequestClose={() => dismiss()} dataAttr="data-label-filter-sheet" scrollKey="labels">
      <div className="px-[18px] pb-2.5 pt-1 text-[16px] font-semibold leading-[22px]">Filter by label</div>
      {listed.map((label) => (
        <PhoneLabelRow key={label.name} name={label.name} checked={picked.includes(label.name)} count={label.count} labelStyle={labelStyle} onToggle={() => toggle(label.name)} />
      ))}
      {picked.length > 0 || filter.length > 0 ? (
        <>
          <div className="my-1 h-px bg-border" />
          <button
            type="button"
            data-phone-label-clear
            onClick={() => {
              setPicked([])
              dismiss()
            }}
            className={PHONE_LABEL_ROW}
          >
            <span aria-hidden className="flex w-[19px] shrink-0 items-center justify-center text-muted">
              <X size={18} />
            </span>
            <span className="min-w-0 flex-1 truncate">Show every thread</span>
          </button>
        </>
      ) : null}
    </MobileBottomSheet>
  )
}
