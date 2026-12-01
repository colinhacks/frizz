import * as RadixDialog from "@radix-ui/react-dialog"
import { useContext, useEffect, useRef, useState } from "react"
import { Check, ChevronDown, Loader2 } from "lucide-react"
import {
  profileGridAllOptions,
  profileGridDisplayParts,
  profileGridListedMoreOptions,
  profileGridListedOptions,
  profileGridResolveSelection,
  profileGridSections,
  profileGridShownModel,
  profileGridSelectionKey,
  profileGridSelectionKnown,
  type ProfileGridGroup,
  type ProfileGridOption,
  type ProfileGridSelection,
} from "../lib/profileGrid.ts"
import { effortLabel } from "../lib/options.ts"
import type { ProfileGridUpgrade } from "./ProfileGridSelector.tsx"
import { PhoneBarHoldContext } from "./Composer.tsx"
import { ExperimentalChip } from "./ui/ExperimentalChip.tsx"
import { Z_POPOVER } from "../lib/layers.ts"
import { handleDialogEscape } from "../lib/selectOverlay.ts"
import { SheetPresence, useSheetDrag, useSheetPhase } from "../lib/sheetMotion.tsx"

// THE PHONE'S MODEL AND EFFORT PICKER — a bottom sheet in place of the desktop's grid popover.
//
// The grid is a matrix: one row per model, one column per effort level, six columns wide once a
// provider offers its ceiling. At 390px it clipped its sixth column on every row that had one (section 0
// of the approved phone mockup, 2026-09-30). The sheet splits the two axes instead: a list of models,
// grouped by provider, then ONE set of effort chips for the model the list has checked. Every model's
// efforts are still the model's own — the chips are rebuilt from the checked row, never shared.
//
// The list scrolls and the effort chips are a footer pinned under it (colinhacks/frizz#131), so the tap
// that commits is never below the fold. With Codex's and Antigravity's models listed, the chips started at
// y=991 in an 844px window; with OpenCode's 80 models open, at y=4,783.
//
// A DROPDOWN group (OpenCode, an ACP agent) is ONE row until it is tapped, as on the desktop, where its
// models sit in a submenu behind a trigger naming the current one (ProfileGridDropdownRow). OpenCode lists
// every model of every provider it holds a key for, and flattened into the sheet that buried every group
// below it. Opened, its rows sit under the same provider headings the desktop submenu draws, so a name two
// providers both list ("GPT-6 Luna") says whose each one is. Opening it is what asks for its list, as
// opening the desktop submenu is: reading OpenCode's list starts the person's OpenCode service.
//
// It WRITES WHAT THE GRID WRITES: one `{ provider, model, effort }` through the caller's
// `onValueChange`, the same callback the popover fires. The only difference is WHEN. Checking a model
// and then an effort would be two writes on the grid's rules, and on a live thread each write is a
// runtime handoff — so the sheet holds the checked pair locally and commits it ONCE, when it closes. An
// effort tap closes it; so do the scrim and Escape. A close that changed nothing writes nothing.
//
// Permissions and runtime options (the grid's per-provider gear) stay on the desktop. The phone picks
// the model and the effort only.

// When the checked model changes, keep the effort if the new model offers it; otherwise its own default,
// then "high", then its first level. A model with no effort axis (an ACP agent) carries "".
function effortFor(option: ProfileGridOption, current: string | undefined): string {
  if (option.efforts.length === 0) return ""
  if (current !== undefined && option.efforts.includes(current)) return current
  // An OpenCode model lists "" (its own default level) first: never pick a level for it.
  if (option.efforts.includes("")) return ""
  if (option.defaultEffort && option.efforts.includes(option.defaultEffort)) return option.defaultEffort
  if (option.efforts.includes("high")) return "high"
  return option.efforts[0] ?? ""
}

function ModelName({ option }: { option: ProfileGridOption }) {
  const suffix = option.edition ? ` ${option.edition}` : ""
  if (!suffix || !option.label.endsWith(suffix)) return <>{option.label}</>
  return <>{option.label.slice(0, -suffix.length)} <span className="text-edition">{option.edition}</span></>
}

// INK CORRECTIONS, measured in sans with the optical-spacing skill's ink-align on the model fixture at 390px,
// dark and light, 2026-12-01. `items-center` centers boxes, and each glyph's ink sat off the cap band of
// the text beside it by: the check beside a 15.5px name −0.88px (high), the chevron beside a 15.5px name
// −0.44px, the chevron beside the 14px "Other models" −1.00px. A transform moves no layout and lands in
// fractions. Re-measure rather than re-guess if a size here changes. (The effort chips' 14px text sat
// 1.06px low in its 36px box: text moves in whole pixels, so 2px of bottom padding lifts it one.)
// The chevrons' `-ml-1` takes the 4px of empty box beside lucide's 16px chevron, so it sits 12px of ink
// from the chip or check before it, the row's own gap, instead of 16.
const INK = {
  check: "translate-y-[0.875px]",
  chevronBesideName: "translate-y-[0.5px]",
  chevronBesideMore: "translate-y-px",
} as const

export function MobileModelSheet({
  groups,
  value,
  onValueChange,
  onClose,
  upgrade,
}: {
  groups: readonly ProfileGridGroup[]
  value?: Partial<ProfileGridSelection>
  onValueChange: (selection: ProfileGridSelection) => void
  onClose: () => void
  upgrade?: ProfileGridUpgrade
}) {
  const [draft, setDraft] = useState<Partial<ProfileGridSelection>>(() => ({ ...value }))
  // Which groups are open: a grid group's "Other models", a dropdown group's whole list. Each opens on
  // the sheet's first frame when it holds the current value, so the checked row is never folded away.
  const [expanded, setExpanded] = useState<Record<string, boolean>>(() => {
    const initial: Record<string, boolean> = {}
    for (const group of groups) {
      if (value?.provider !== group.id) continue
      if (group.layout === "dropdown") {
        initial[group.id] = true
        continue
      }
      const shown = profileGridShownModel(group, value.model)
      if (profileGridListedMoreOptions(group).some((option) => option.model === shown)) initial[group.id] = true
    }
    return initial
  })
  // Up on the next frame, and down again while PhoneProfileSelector's <SheetPresence> holds it after the
  // close, as the phone's other sheets do (lib/sheetMotion.tsx).
  const { phase, onTransitionEnd } = useSheetPhase()
  const [content, setContent] = useState<HTMLDivElement | null>(null)
  const [scrim, setScrim] = useState<HTMLDivElement | null>(null)

  const draftRef = useRef(draft)
  draftRef.current = draft
  const closedRef = useRef(false)
  // Opened again while it was still leaving, it is this same sheet coming back, and it can close again.
  useEffect(() => {
    if (phase !== "leaving") closedRef.current = false
  }, [phase])
  function close(selection: Partial<ProfileGridSelection> = draftRef.current) {
    if (closedRef.current) return
    closedRef.current = true
    // The sheet leaves showing what it closed on: the effort just pressed is the checked one on the way
    // down, while the chip under it already reads the new value.
    setDraft(selection)
    const focused = document.activeElement
    if (focused instanceof HTMLElement && content?.contains(focused)) focused.blur()
    const known = profileGridSelectionKnown(groups, selection)
    const changed = !value?.model || !known || profileGridSelectionKey({ provider: selection.provider ?? "", model: selection.model ?? "", effort: selection.effort ?? "" })
      !== profileGridSelectionKey({ provider: value.provider ?? "", model: value.model, effort: value.effort ?? "" })
    if (known && changed && selection.provider && selection.model) {
      onValueChange(profileGridResolveSelection(groups, { provider: selection.provider, model: selection.model, effort: selection.effort ?? "" }))
    }
    onClose()
  }
  // Swipe down to close, which commits the checked row as a scrim tap does. A pull that starts in the
  // scrolled list scrolls it instead (useSheetDrag).
  useSheetDrag(content, scrim, () => close())

  const draftGroup = groups.find((group) => group.id === draft.provider)
  const shownDraftModel = draftGroup ? profileGridShownModel(draftGroup, draft.model) : draft.model
  const checkedOption = draftGroup
    ? profileGridAllOptions(draftGroup).find((option) => option.model === shownDraftModel)
    : undefined

  // Request lazy option lists: immediately for grid groups whose rows are visible on open, and on
  // demand for dropdown groups (OpenCode, ACP) once the person opens one or the sheet opens on it.
  useEffect(() => {
    for (const group of groups) if (group.layout !== "dropdown") group.onRequestOptions?.()
  }, [groups])
  useEffect(() => {
    if (draftGroup?.layout === "dropdown") draftGroup.onRequestOptions?.()
  }, [draftGroup])

  // Bring the checked row into view once per open, when it is below the fold: OpenCode's current model can
  // sit sixty rows into its list. Not while that list is loading, when the row on screen is the configured
  // model's stand-in and the real one has not arrived to take its place.
  const [scroller, setScroller] = useState<HTMLDivElement | null>(null)
  const revealedRef = useRef(false)
  const draftCount = draftGroup ? profileGridAllOptions(draftGroup).length : 0
  useEffect(() => {
    if (!scroller || revealedRef.current || draftGroup?.loading) return
    const row = scroller.querySelector<HTMLElement>(`[data-mobile-model-row][aria-checked="true"]`)
    if (!row) return
    revealedRef.current = true
    // From the two boxes, not offsetTop: the row's offset parent is the sheet, not the list.
    const box = scroller.getBoundingClientRect()
    const rowBox = row.getBoundingClientRect()
    if (rowBox.bottom > box.bottom) scroller.scrollTop += rowBox.top - box.top - (box.height - rowBox.height) / 2
  }, [scroller, draftGroup?.loading, draftCount])

  // A group opened by a tap scrolls up to meet the finger: OpenCode is the last group, so its rows (and its
  // "Loading models…" while it asks) opened below the fold, and the tap looked like it did nothing. Its
  // row goes to the list's top, or as near as the list's length allows, and again once a lazy list
  // arrives and makes the room.
  // Keyed on the loading flag and the row count, never on the group object, which is new on every render:
  // after the list has arrived nothing changes, and the person's own scrolling is left alone.
  const [opening, setOpening] = useState<string | null>(null)
  const openingGroup = groups.find((group) => group.id === opening)
  const openingLoading = Boolean(openingGroup?.loading)
  const openingCount = openingGroup ? profileGridAllOptions(openingGroup).length : 0
  useEffect(() => {
    if (!scroller || !opening) return
    const trigger = scroller.querySelector<HTMLElement>(`[data-mobile-model-dropdown="${opening}"], [data-mobile-model-more="${opening}"]`)
    if (trigger) scroller.scrollTo({ top: scroller.scrollTop + trigger.getBoundingClientRect().top - scroller.getBoundingClientRect().top, behavior: "smooth" })
  }, [scroller, opening, openingLoading, openingCount])

  const row = (group: ProfileGridGroup, option: ProfileGridOption, providerColumn: string | null, dim = false, first = false) => {
    // OpenCode's and Antigravity's configured model is checked on its own model's row.
    const checked = draft.provider === group.id && profileGridShownModel(group, draft.model) === option.model
    return (
      <button
        key={option.model}
        type="button"
        role="radio"
        aria-checked={checked}
        data-mobile-model-row={option.model}
        onClick={() => setDraft({ provider: group.id, model: option.model, effort: effortFor(option, draft.effort) })}
        className="flex min-h-[48px] w-full items-center gap-3 px-[18px] text-left active:bg-hover"
      >
        {/* The provider names its group once, in a muted column the model names align past —
          wide enough for "Claude Code" whole at this size. */}
        <span className="w-[78px] shrink-0 truncate text-[12.5px] text-muted">{providerColumn ?? ""}</span>
        <span className={`min-w-0 flex-1 truncate ${dim ? "text-[15px] text-fg/90" : "text-[15.5px] text-fg"}`}>
          <ModelName option={option} />
        </span>
        {first && <GroupMarks group={group} />}
        {checked && <Check aria-hidden size={18} strokeWidth={2.6} className={`shrink-0 text-fg ${INK.check}`} />}
      </button>
    )
  }

  // The rows a group's list takes once open, under provider headings when it spans several providers, as
  // the desktop submenu heads them. Sticky, so a row sixty down a long list still says whose it is.
  const sectioned = (group: ProfileGridGroup, options: readonly ProfileGridOption[], dim: boolean) => {
    const { sections, headed } = profileGridSections(options)
    if (!headed) return options.map((option) => row(group, option, null, dim))
    return sections.map((section, index) => (
      <div key={section.label || `s${index}`} role="group" aria-label={section.label || undefined}>
        {section.label && (
          // 18px of row padding, the 78px provider column and the row's 12px gap: over the model names.
          <div data-mobile-model-section={section.label} className="sticky top-0 z-[1] flex h-[30px] items-center bg-panel pl-[108px] pr-[18px] text-[12.5px] font-medium leading-4 text-muted">
            <span className="truncate">{section.label}</span>
          </div>
        )}
        {section.options.map((option) => row(group, option, null, dim))}
      </div>
    ))
  }

  const efforts = checkedOption?.efforts ?? []
  // EVERY CHIP WHOLE, on an equal-width grid that wraps. Claude Code's six levels at 14px measure ~410px
  // of chip and the sheet has 339px at 375 wide; the row used to scroll sideways and cut Ultracode in
  // half. Up to four levels make one row, five or six two rows of three, more than six rows of four — so
  // no row is a lone chip, and every chip is wider than "Ultracode" (66px) at 375px.
  const effortColumns = efforts.length <= 4 ? efforts.length : efforts.length <= 6 ? 3 : 4
  const activeEffort = checkedOption && draft.effort === "" && checkedOption.allowDefaultEffort ? (checkedOption.defaultEffort ?? "") : draft.effort

  // A RADIX DIALOG, not a bare portal: the sheet opens from inside other modal layers — the thread
  // drawer and the new-thread page are both Radix dialogs, which make everything outside themselves
  // inert and dismiss on any press outside. A nested Radix dialog is the one layer they yield to, and it
  // brings Escape (this sheet only — the layer underneath does not also unwind) and the focus trap.
  // The popover layer (lib/layers.ts) clears every surface a model chip can sit in, the GitHub picker's
  // dialog included.
  return (
    <RadixDialog.Root open onOpenChange={(open) => { if (!open) close() }}>
      <RadixDialog.Portal>
        <RadixDialog.Overlay
          ref={setScrim}
          data-mobile-model-sheet-scrim
          data-sheet-phase={phase}
          className={`phone-sheet-scrim fixed inset-0 ${Z_POPOVER} bg-scrim-50`}
        />
        <RadixDialog.Content
          ref={setContent}
          data-mobile-model-sheet
          data-sheet-phase={phase}
          onTransitionEnd={onTransitionEnd}
          aria-describedby={undefined}
          // Escape closes this sheet and not the new-thread page or drawer it opened from.
          onEscapeKeyDown={handleDialogEscape}
          // Focus nothing on open (a focused row would draw a ring the tap did not ask for), and give it
          // back to nobody on close: returning it to the prompt would raise the keyboard again.
          onOpenAutoFocus={(event) => event.preventDefault()}
          onCloseAutoFocus={(event) => event.preventDefault()}
          className={`fixed inset-x-0 bottom-0 ${Z_POPOVER} flex max-h-[86%] flex-col overflow-hidden rounded-t-[16px] border-t border-border-strong bg-panel pb-[calc(10px+env(safe-area-inset-bottom))] shadow-[0_-20px_60px_-10px_var(--sheet-shadow)] outline-none phone-sheet`}
        >
          <div className="mx-auto mt-[10px] h-[4px] w-[36px] shrink-0 rounded-full bg-muted/35" />
          <div ref={setScroller} data-scroll-view="one" data-mobile-model-list className="min-h-0 flex-1 overflow-y-auto overscroll-contain scrollbar-none">
            {/* The list's top padding is the title's: padding on the scroller would show rows above a stuck
                provider heading. */}
            <RadixDialog.Title className="px-[18px] pb-2.5 pt-3 text-[16px] font-semibold text-fg">Model</RadixDialog.Title>
            {groups.map((group, gi) => {
              const listed = profileGridListedOptions(group)
              const listedMore = profileGridListedMoreOptions(group)
              const open = Boolean(expanded[group.id])
              const toggle = () => {
                if (!open && group.layout === "dropdown") group.onRequestOptions?.()
                setOpening(open ? null : group.id)
                setExpanded((prev) => ({ ...prev, [group.id]: !prev[group.id] }))
              }
              const status = (group.loading || group.notice) && (group.layout !== "dropdown" || open) && (
                // Under the model names: the row's padding, the provider column and its gap.
                <div className="flex items-center gap-2 py-2 pl-[108px] pr-[18px] text-[13px] text-muted">
                  {group.loading && <Loader2 aria-hidden size={13} className="shrink-0 animate-spin" />}
                  {group.loading ? "Loading models…" : group.notice}
                </div>
              )
              if (group.layout === "dropdown") {
                // The desktop trigger's model: the checked one when this group holds it, else the group's
                // configured model (ProfileGridDropdownRow).
                const chosen = draft.provider === group.id
                const shownModel = profileGridShownModel(group, chosen ? draft.model : group.options[0]?.model)
                const current = profileGridAllOptions(group).find((option) => option.model === shownModel) ?? listed[0]
                return (
                  <div key={group.id} className={gi > 0 ? "border-t border-border" : ""}>
                    <button
                      type="button"
                      aria-expanded={open}
                      aria-label={`${group.label} models`}
                      data-mobile-model-dropdown={group.id}
                      onClick={toggle}
                      className="flex min-h-[48px] w-full items-center gap-3 px-[18px] text-left active:bg-hover"
                    >
                      <span className="w-[78px] shrink-0 truncate text-[12.5px] text-muted">{group.label}</span>
                      <span className={`min-w-0 flex-1 truncate text-[15.5px] ${chosen ? "text-fg" : "text-fg/90"}`}>
                        {current ? <ModelName option={current} /> : "Models"}
                      </span>
                      <GroupMarks group={group} />
                      {/* Folded with the checked model inside, the trigger says so. */}
                      {chosen && !open && <Check aria-hidden size={18} strokeWidth={2.6} className={`shrink-0 text-fg ${INK.check}`} />}
                      <ChevronDown aria-hidden size={16} className={`-ml-1 shrink-0 text-muted transition-transform ${open ? "rotate-180" : ""} ${INK.chevronBesideName}`} />
                    </button>
                    {open && (
                      <div role="radiogroup" aria-label={group.label}>
                        {sectioned(group, listed, false)}
                      </div>
                    )}
                    {status}
                  </div>
                )
              }
              return (
                <div key={group.id} className={gi > 0 ? "border-t border-border" : ""}>
                  <div role="radiogroup" aria-label={group.label}>
                    {listed.map((option, oi) => row(group, option, oi === 0 ? group.label : null, false, oi === 0))}
                  </div>
                  {listedMore.length > 0 && (
                    <>
                      <button
                        type="button"
                        aria-expanded={open}
                        data-mobile-model-more={group.id}
                        onClick={toggle}
                        className="flex min-h-[44px] w-full items-center gap-3 px-[18px] text-left active:bg-hover"
                      >
                        <span className="w-[78px] shrink-0 truncate text-[12.5px] text-muted">{listed.length === 0 ? group.label : ""}</span>
                        <span className="min-w-0 flex-1 truncate text-[14px] text-muted">{group.moreLabel ?? "Other models"}</span>
                        {listed.length === 0 && <GroupMarks group={group} />}
                        <ChevronDown aria-hidden size={16} className={`-ml-1 shrink-0 text-muted transition-transform ${open ? "rotate-180" : ""} ${INK.chevronBesideMore}`} />
                      </button>
                      {open && (
                        <div role="radiogroup" aria-label={group.moreLabel ?? "Other models"}>
                          {sectioned(group, listedMore, true)}
                        </div>
                      )}
                    </>
                  )}
                  {status}
                </div>
              )
            })}
            {groups.every((group) => profileGridAllOptions(group).length === 0) && (
              <div className="px-[18px] py-3 text-[14px] text-muted">No models available</div>
            )}
          </div>
          <div data-mobile-model-footer className="shrink-0 border-t border-border pt-2.5">
            <div className="px-[18px] pb-2 text-[16px] font-semibold text-fg">Effort</div>
            {checkedOption && efforts.some(Boolean) ? (
              <div
                role="radiogroup"
                aria-label="Effort"
                data-mobile-effort-grid
                className="grid gap-x-1.5 gap-y-2 px-[18px] pb-1"
                style={{ gridTemplateColumns: `repeat(${effortColumns}, minmax(0, 1fr))` }}
              >
                {efforts.map((effort) => {
                  const on = activeEffort === effort
                  return (
                    <button
                      key={effort}
                      type="button"
                      role="radio"
                      aria-checked={on}
                      data-mobile-effort={effort}
                      // Picking an effort is the last choice the sheet holds, so it commits and closes.
                      onClick={() => close({ ...draft, effort })}
                      // 36px of chip, 44px of target: the hit area reaches 4px past each edge.
                      className={`relative inline-flex h-[36px] min-w-0 items-center justify-center rounded-full border px-2 pb-[2px] text-[14px] after:absolute after:inset-x-0 after:-inset-y-[4px] after:content-[''] ${
                        on ? "border-fg bg-fg font-semibold text-bg" : "border-border-strong text-muted active:bg-hover"
                      }`}
                    >
                      <span className="truncate">{effortLabel(effort)}</span>
                    </button>
                  )
                })}
              </div>
            ) : (
              <div data-mobile-effort-empty className="px-[18px] pb-1 text-[14px] text-muted">
                {checkedOption ? "Set by the agent" : "Choose a model first"}
              </div>
            )}
            {upgrade && (
              <div data-mobile-model-upgrade className="mx-[18px] mt-3 flex items-center gap-3 border-t border-border pt-3">
                <span className="min-w-0 flex-1 text-[13px] leading-[18px] text-muted">
                  {upgrade.staged
                    ? `This thread will upgrade to ${upgrade.latest} on its next turn`
                    : `This thread will auto-upgrade to ${upgrade.latest} after its next compaction`}
                </span>
                {!upgrade.staged && (
                  <button
                    type="button"
                    disabled={upgrade.blockedReason !== null || upgrade.pending}
                    title={upgrade.blockedReason ?? undefined}
                    onClick={() => {
                      upgrade.onUpgrade()
                      close()
                    }}
                    className="flex h-[36px] shrink-0 items-center rounded-full border border-border-strong px-[13px] text-[14px] text-fg active:bg-hover disabled:opacity-45"
                  >
                    Upgrade now
                  </button>
                )}
              </div>
            )}
          </div>
        </RadixDialog.Content>
      </RadixDialog.Portal>
    </RadixDialog.Root>
  )
}

// What the desktop menu writes beside the provider's name, on the row that carries the name here. Under the
// group's last model it read as that model's caption.
function GroupMarks({ group }: { group: ProfileGridGroup }) {
  return (
    <>
      {group.experimental && <ExperimentalChip className="shrink-0" />}
      {group.signedOut && <span data-mobile-model-signed-out className="shrink-0 text-[12.5px] text-muted">Not signed in</span>}
    </>
  )
}

/**
 * The phone's model chip ("Opus 5.5 · High ⌄") and the sheet behind it. Takes the grid selector's own
 * props, so every surface that renders a ProfileGridSelector gets the phone picker from the same call.
 */
export function PhoneProfileSelector({
  groups,
  value,
  pending,
  onValueChange,
  placeholder,
  ariaLabel,
  title,
  disabled = false,
  runningModelLabel,
  upgrade,
}: {
  groups: readonly ProfileGridGroup[]
  value?: Partial<ProfileGridSelection>
  pending?: Partial<ProfileGridSelection>
  onValueChange: (selection: ProfileGridSelection) => void
  placeholder?: string
  ariaLabel: string
  title?: string
  disabled?: boolean
  runningModelLabel?: string
  upgrade?: ProfileGridUpgrade
}) {
  const [open, setOpenState] = useState(false)
  // Inside the thread bar's toolbar, keep the bar open while the sheet is up (PhoneBarHoldContext).
  const hold = useContext(PhoneBarHoldContext)
  const setOpen = (next: boolean) => {
    setOpenState(next)
    hold?.(next)
  }
  useEffect(() => {
    if (disabled && open) setOpen(false)
  }, [disabled])
  useEffect(() => () => hold?.(false), [hold])
  const { name, edition, effort } = profileGridDisplayParts(groups, value, placeholder, runningModelLabel)
  const isPending = Boolean(pending?.model || pending?.effort)
  return (
    <>
      <button
        type="button"
        aria-label={ariaLabel}
        aria-haspopup="dialog"
        aria-expanded={open}
        title={title}
        disabled={disabled}
        data-phone-profile-chip
        data-profile-known={profileGridSelectionKnown(groups, value) ? "true" : "false"}
        // Pressing the chip must not take focus from the prompt: in the thread's bar, a blur collapses
        // the row the chip sits in before the click lands. The click itself closes the keyboard (below).
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => {
          // A sheet opened with the keyboard up closes the keyboard first (the approved design).
          if (document.activeElement instanceof HTMLElement) document.activeElement.blur()
          setOpen(true)
        }}
        // 32px of chip, 44px of target.
        className="relative inline-flex h-[32px] min-w-0 max-w-full shrink items-center gap-[5px] rounded-full border border-border-strong bg-bg px-[11px] text-[13.5px] font-medium text-fg after:absolute after:inset-x-0 after:-inset-y-[6px] after:content-[''] active:bg-hover disabled:opacity-45"
      >
        <span className="min-w-0 truncate">
          {name}
          {edition && <> <span className="text-edition">{edition}</span></>}
          {effort && ` · ${effort}`}
        </span>
        {isPending
          ? <Loader2 aria-hidden size={13} className="shrink-0 animate-spin text-muted" />
          : <ChevronDown aria-hidden size={13} strokeWidth={2.4} className="shrink-0 text-muted" />}
      </button>
      <SheetPresence>
        {open && (
          <MobileModelSheet
            groups={groups}
            value={value}
            onValueChange={onValueChange}
            onClose={() => setOpen(false)}
            upgrade={upgrade}
          />
        )}
      </SheetPresence>
    </>
  )
}
