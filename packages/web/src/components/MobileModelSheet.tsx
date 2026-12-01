import * as RadixDialog from "@radix-ui/react-dialog"
import { useContext, useEffect, useRef, useState, type ReactNode } from "react"
import { ChevronDown, Loader2 } from "lucide-react"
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
import { CheckMark, CheckRow, onCapBand } from "./ui/CheckRow.tsx"
import { StepSlider } from "./ui/StepSlider.tsx"
import { Z_POPOVER } from "../lib/layers.ts"
import { handleDialogEscape } from "../lib/selectOverlay.ts"

// THE PHONE'S MODEL AND EFFORT PICKER — a bottom sheet in place of the desktop's grid popover.
//
// The grid is a matrix: one row per model, one column per effort level, six columns wide once a
// provider offers its ceiling. At 390px it clipped its sixth column on every row that had one (section 0
// of the approved phone mockup, 2026-09-30). The sheet splits the two axes instead: a list of models,
// grouped by provider, and ONE effort slider, under the model the list has checked. Every model's efforts
// are still the model's own — the slider's steps are the checked row's, never shared.
//
// THE SLIDER IS ON THE CHECKED ROW, not in a footer under the list (2026-12-02). A footer pinned under the
// list (colinhacks/frizz#131) kept the effort on screen, but it set the effort of whichever model was
// checked, and with OpenCode's list open that model was off screen: the control and the model it changed
// were never in view together. On the row, the slider moves with its model, and it can only be the
// checked model's.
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
// runtime handoff — so the sheet holds the checked pair locally and commits it ONCE, when it closes: on
// Done, the scrim or Escape. A slider is moved more than once on the way to its value, so moving it
// closes nothing. A close that changed nothing writes nothing.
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

// INK ON THE CAP BAND. A check or chevron beside a name sits on the name's baseline and is moved onto its cap
// band by the browser (ui/CheckRow's onCapBand), not by a fitted nudge: fitted nudges here read right on one
// row and a pixel off on another, as rows landed on different fractions of a pixel (2026-12-01). lucide's
// chevron-down paints y 9–15 of 24, so its ink is centered in its box. The chevron's `-ml-1` takes the 4px
// of empty box beside lucide's 16px chevron, so it sits 12px of ink from the chip or check before it, the
// row's own gap, instead of 16.
const CHEVRON_TRIM = "-ml-1"

// HOW THE EFFORT SLIDER COMES AND GOES. Checking another model moves the slider from one row to the next,
// and a slider that blinks out of one row and into another jumps every row between them by its height at
// once. So the slider opens and shuts: its height runs from nothing to its own (a grid row from 0fr to
// 1fr, which needs no measuring) while it fades, and the row it leaves keeps drawing its slider, inert,
// until that has shut (`leaving`). With both moving at once, the rows between them glide instead of jump.
const SLIDER_MS = 240

function Collapse({ open, instant, children }: { open: boolean; instant: boolean; children: ReactNode }) {
  // Shut on its first frame and open on the next, so an opening slider runs its transition. One the sheet
  // opens on is drawn open at once: it arrives with the sheet's own slide.
  const [shown, setShown] = useState(instant && open)
  useEffect(() => {
    const frame = requestAnimationFrame(() => setShown(open))
    return () => cancelAnimationFrame(frame)
  }, [open])
  return (
    <div
      inert={!open}
      className={`grid transition-[grid-template-rows,opacity] ease-[cubic-bezier(0.32,0.72,0,1)] motion-reduce:transition-none ${
        shown ? "grid-rows-[1fr] opacity-100" : "grid-rows-[0fr] opacity-0"
      }`}
      style={{ transitionDuration: `${SLIDER_MS}ms` }}
    >
      <div className="min-h-0 overflow-hidden">{children}</div>
    </div>
  )
}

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
  // Slide up on the next frame, as the phone's other sheets do (MobileAnswerSheet, the board's ⋯).
  const [shown, setShown] = useState(false)
  useEffect(() => {
    const raf = requestAnimationFrame(() => setShown(true))
    return () => cancelAnimationFrame(raf)
  }, [])

  const draftRef = useRef(draft)
  draftRef.current = draft
  const closedRef = useRef(false)
  function close(selection: Partial<ProfileGridSelection> = draftRef.current) {
    if (closedRef.current) return
    closedRef.current = true
    const known = profileGridSelectionKnown(groups, selection)
    const changed = !value?.model || !known || profileGridSelectionKey({ provider: selection.provider ?? "", model: selection.model ?? "", effort: selection.effort ?? "" })
      !== profileGridSelectionKey({ provider: value.provider ?? "", model: value.model, effort: value.effort ?? "" })
    if (known && changed && selection.provider && selection.model) {
      onValueChange(profileGridResolveSelection(groups, { provider: selection.provider, model: selection.model, effort: selection.effort ?? "" }))
    }
    onClose()
  }

  const draftGroup = groups.find((group) => group.id === draft.provider)
  const shownDraftModel = draftGroup ? profileGridShownModel(draftGroup, draft.model) : draft.model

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
    // The row and the effort slider under it, as one.
    const row = scroller.querySelector<HTMLElement>(`[data-mobile-model-row][aria-checked="true"]`)?.closest<HTMLElement>("[data-mobile-model-item]")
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

  // The row a pick just unchecked, with the effort its slider showed, keeps drawing its slider while it
  // shuts (Collapse). `picked` is false until the first tap, so the slider the sheet opens on is drawn
  // open rather than opened.
  const [leaving, setLeaving] = useState<{ key: string; effort: string } | null>(null)
  const [picked, setPicked] = useState(false)
  const leavingTimer = useRef<number | undefined>(undefined)
  useEffect(() => () => window.clearTimeout(leavingTimer.current), [])
  const checkedKey = draftGroup && draft.model ? `${draftGroup.id}\n${shownDraftModel}` : undefined

  // A row checked by a tap opens its slider, which can land under the list's bottom edge: bring it up once
  // the slider has opened, since until then the row is not its full height.
  const pickedRef = useRef(false)
  const pick = (group: ProfileGridGroup, option: ProfileGridOption) => {
    const key = `${group.id}\n${option.model}`
    if (checkedKey && checkedKey !== key) {
      setLeaving({ key: checkedKey, effort: draft.effort ?? "" })
      window.clearTimeout(leavingTimer.current)
      leavingTimer.current = window.setTimeout(() => setLeaving(null), SLIDER_MS + 40)
    }
    pickedRef.current = true
    setPicked(true)
    setDraft({ provider: group.id, model: option.model, effort: effortFor(option, draft.effort) })
  }
  useEffect(() => {
    if (!pickedRef.current) return
    pickedRef.current = false
    const timer = window.setTimeout(() => {
      const item = scroller?.querySelector<HTMLElement>(`[data-mobile-model-row][aria-checked="true"]`)?.closest<HTMLElement>("[data-mobile-model-item]")
      if (!scroller || !item) return
      const box = scroller.getBoundingClientRect()
      const itemBox = item.getBoundingClientRect()
      if (itemBox.bottom > box.bottom) scroller.scrollBy({ top: Math.min(itemBox.bottom - box.bottom, itemBox.top - box.top), behavior: "smooth" })
    }, SLIDER_MS)
    return () => window.clearTimeout(timer)
  }, [scroller, draft.provider, draft.model])

  // The step a slider shows: a Claude model run on its default ("") shows that default's level.
  const shownEffort = (option: ProfileGridOption, effort = draft.effort ?? "") =>
    effort === "" && option.allowDefaultEffort ? (option.defaultEffort ?? "") : effort

  const row = (group: ProfileGridGroup, option: ProfileGridOption, providerColumn: string | null, dim = false, first = false) => {
    // OpenCode's and Antigravity's configured model is checked on its own model's row.
    const checked = draft.provider === group.id && profileGridShownModel(group, draft.model) === option.model
    // One level is no choice, and none (an ACP agent) is the agent's own: either way, no slider. An
    // OpenCode model lists "" (its own default) among its levels, and that is a step like any other.
    const slidable = option.efforts.length > 1
    const leavingHere = leaving?.key === `${group.id}\n${option.model}` && !checked ? leaving : undefined
    const effort = shownEffort(option, leavingHere ? leavingHere.effort : undefined)
    const open = checked && slidable
    return (
      <div
        key={option.model}
        data-mobile-model-item={option.model}
        className={`transition-colors motion-reduce:transition-none ${open ? "bg-hover/50" : ""}`}
        style={{ transitionDuration: `${SLIDER_MS}ms` }}
      >
        <CheckRow
          checked={checked}
          data={{ "data-mobile-model-row": option.model }}
          onSelect={() => pick(group, option)}
          // The provider names its group once, in a muted column the model names align past — wide enough
          // for "Claude Code" whole at this size.
          leading={<span className="w-[78px] shrink-0 truncate text-[12.5px] text-muted">{providerColumn ?? ""}</span>}
          after={first ? <GroupMarks group={group} /> : undefined}
          className={dim ? "text-[15px] text-fg/90" : "text-[15.5px] text-fg"}
        >
          <ModelName option={option} />
        </CheckRow>
        {slidable && (open || leavingHere) && (
          <Collapse open={open} instant={!picked}>
            {/* Under the model names: the row's padding, the provider column and its gap. */}
            <div data-mobile-effort-panel={open ? "" : undefined} className="pb-2.5 pl-[108px] pr-[18px]">
              <div className="flex items-baseline justify-between">
                <span className="text-[13px] text-muted">Effort</span>
                {/* In the picker's small caps, as the desktop trigger and grid draw every level: "Xhigh"
                    reads as one word there and not in running text. */}
                <span data-mobile-effort-value={open ? "" : undefined} className="petite-caps text-[13px] font-semibold text-fg">
                  {effortLabel(effort)}
                </span>
              </div>
              <StepSlider
                steps={option.efforts.map((level) => ({ value: level, label: effortLabel(level) }))}
                value={effort}
                onChange={(next) => setDraft((previous) => ({ ...previous, effort: next }))}
                label={`Effort for ${option.label}`}
                unsetLabel={effortLabel(effort)}
                data={open ? { "data-mobile-effort-slider": option.model } : undefined}
              />
            </div>
          </Collapse>
        )}
      </div>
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
          data-mobile-model-sheet-scrim
          className={`fixed inset-0 ${Z_POPOVER} bg-scrim-50 transition-opacity duration-200 ${shown ? "opacity-100" : "opacity-0"}`}
        />
        <RadixDialog.Content
          data-mobile-model-sheet
          aria-describedby={undefined}
          // Escape closes this sheet and not the new-thread page or drawer it opened from.
          onEscapeKeyDown={handleDialogEscape}
          // Focus nothing on open (a focused row would draw a ring the tap did not ask for), and give it
          // back to nobody on close: returning it to the prompt would raise the keyboard again.
          onOpenAutoFocus={(event) => event.preventDefault()}
          onCloseAutoFocus={(event) => event.preventDefault()}
          className={`fixed inset-x-0 bottom-0 ${Z_POPOVER} flex max-h-[86%] flex-col overflow-hidden rounded-t-[16px] border-t border-border-strong bg-panel pb-[calc(10px+env(safe-area-inset-bottom))] shadow-[0_-20px_60px_-10px_var(--sheet-shadow)] outline-none transition-transform duration-200 ease-out motion-reduce:transition-none ${
            shown ? "translate-y-0" : "translate-y-full"
          }`}
        >
          <div className="mx-auto mt-[10px] h-[4px] w-[36px] shrink-0 rounded-full bg-muted/35" />
          {/* Over the list, not in it, so Done stays in reach however far down the list is scrolled. */}
          <div className="flex shrink-0 items-center justify-between px-[18px] pb-1.5 pt-1.5">
            <RadixDialog.Title className="text-[16px] font-semibold text-fg">Model</RadixDialog.Title>
            {/* Commits the checked model and its effort, as the scrim and Escape do. `-mr-3` lands the
                word's ink on the 18px inset the rows end on. */}
            <button
              type="button"
              data-mobile-model-done
              onClick={() => close()}
              className="relative -mr-3 h-[34px] rounded-full px-3 text-[15px] font-semibold text-fg after:absolute after:inset-x-0 after:-inset-y-[5px] after:content-[''] active:bg-hover"
            >
              Done
            </button>
          </div>
          <div ref={setScroller} data-scroll-view="one" data-mobile-model-list className="min-h-0 flex-1 overflow-y-auto overscroll-contain scrollbar-none">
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
                      <span className={`flex min-w-0 flex-1 items-baseline gap-3 text-[15.5px] ${chosen ? "text-fg" : "text-fg/90"}`}>
                        <span className="min-w-0 flex-1 truncate">{current ? <ModelName option={current} /> : "Models"}</span>
                        <span className="flex shrink-0 items-center gap-3 self-center empty:hidden">
                          <GroupMarks group={group} />
                        </span>
                        {/* Folded with the checked model inside, the trigger says so. */}
                        {chosen && !open && <CheckMark beside className="text-fg" />}
                        <ChevronDown aria-hidden size={16} style={onCapBand(16)} className={`${CHEVRON_TRIM} shrink-0 text-muted transition-transform ${open ? "rotate-180" : ""}`} />
                      </span>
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
                        <span className="flex min-w-0 flex-1 items-baseline gap-3 text-[14px] text-muted">
                          <span className="min-w-0 flex-1 truncate">{group.moreLabel ?? "Other models"}</span>
                          {listed.length === 0 && (
                            <span className="flex shrink-0 items-center gap-3 self-center empty:hidden">
                              <GroupMarks group={group} />
                            </span>
                          )}
                          <ChevronDown aria-hidden size={16} style={onCapBand(16)} className={`${CHEVRON_TRIM} shrink-0 transition-transform ${open ? "rotate-180" : ""}`} />
                        </span>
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
          {/* A thread whose model has a newer edition says so under the list, where it stays in view. */}
          {upgrade && (
            <div data-mobile-model-footer className="shrink-0 border-t border-border pt-2.5">
              <div data-mobile-model-upgrade className="mx-[18px] flex items-center gap-3">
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
            </div>
          )}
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
      {open && (
        <MobileModelSheet
          groups={groups}
          value={value}
          onValueChange={onValueChange}
          onClose={() => setOpen(false)}
          upgrade={upgrade}
        />
      )}
    </>
  )
}
