import * as RadixDialog from "@radix-ui/react-dialog"
import { useContext, useEffect, useId, useRef, useState } from "react"
import { ArrowUpRight, ChevronDown, Loader2 } from "lucide-react"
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
import { CLAUDE_LAUNCH_PERMISSION_LINE, PERMISSION_SHORT, effortLabel } from "../lib/options.ts"
import { OTHER_AGENTS_LABEL, type NotInstalledAgent } from "../lib/notInstalledAgents.ts"
import { accountWord } from "../lib/accountWord.ts"
import { SIGNED_IN_ACCOUNT_LABEL, profileGridChipAccount, type ProfileGridAccounts } from "../lib/threadAccounts.ts"
import type { ProfileGridUpgrade } from "./ProfileGridSelector.tsx"
import { PhoneBarHoldContext } from "./Composer.tsx"
import { ExperimentalChip } from "./ui/ExperimentalChip.tsx"
import { CheckMark, CheckRow, onCapBand } from "./ui/CheckRow.tsx"
import { Fold } from "./ui/Fold.tsx"
import { Z_POPOVER } from "../lib/layers.ts"
import { handleDialogEscape } from "../lib/selectOverlay.ts"
import { SHEET_EASE, SheetPresence, useSheetDrag, useSheetPhase, useSheetSlide } from "../lib/sheetMotion.tsx"
import { useSteadyCodexRows } from "../hooks/useSteadyCodexRows.ts"
import { useBackClosesLayer } from "../lib/backDismiss.ts"

// THE PHONE'S MODEL AND EFFORT PICKER — a bottom sheet in place of the desktop's grid popover.
//
// The grid is a matrix: one row per model, one column per effort level, six columns wide once a
// provider offers its ceiling. At 390px it clipped its sixth column on every row that had one (section 0
// of the approved phone mockup, 2026-09-30). The sheet splits the two axes instead: a list of models,
// grouped by provider, and ONE set of effort levels, under the model the list has checked. Every model's
// efforts are still the model's own — the levels are the checked row's, never shared.
//
// THE LEVELS ARE ON THE CHECKED ROW, not in a footer under the list (2026-12-01). A footer pinned under the
// list (colinhacks/frizz#131) kept the effort on screen, but it set the effort of whichever model was
// checked, and with OpenCode's list open that model was off screen: the control and the model it changed
// were never in view together. On the row, the levels move with their model.
//
// SMALL CHIPS THAT WRAP, each as wide as its label (maintainer 2026-12-01). A slider named only the level it
// sat on; tabs need every level on one row, and no width can be promised there: an OpenCode model names its
// own variants, and Codex and Antigravity list what their servers send. Radio rows took any count but cost a
// 42px line per level. Chips take any count and any length in a line or two.
//
// NO PROVIDER COLUMN. The provider heads its group on a line of its own, and the model names sit at the
// row's own inset: a 78px column the names aligned past pushed every name, and the levels under it, 108px
// in.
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
// Done, the scrim or Escape. Picking a level closes nothing, so a pick can be changed before it is written.
// A close that changed nothing writes nothing.
//
// Permissions and runtime options (the grid's per-provider gear) stay on the desktop. The phone picks
// the model and the effort only. It does READ the mode a new Claude thread starts in, on the new-thread page:
// beside the Claude heading, where the desktop joins its selector to the model chip (GroupMarks).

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

// HOW THE LEVELS COME AND GO. Checking another model moves the levels from one row to the next, and levels
// that blink out of one row and into another jump every row between them by their height at once. So they
// open and shut in a ui/Fold, both on this clock, and the sheet slides to the height they leave it
// (useSheetSlide): the rows between them glide. Their height itself was animated until 2026-12-23, a layout of the
// whole list on every frame.
const LEVELS = { duration: 240, easing: SHEET_EASE }

export function MobileModelSheet({
  groups,
  value,
  onValueChange,
  onClose,
  upgrade,
  notInstalled = [],
  claudePermission,
  accounts,
}: {
  groups: readonly ProfileGridGroup[]
  value?: Partial<ProfileGridSelection>
  onValueChange: (selection: ProfileGridSelection) => void
  onClose: () => void
  upgrade?: ProfileGridUpgrade
  notInstalled?: readonly NotInstalledAgent[]
  claudePermission?: ClaudePermission
  accounts?: ProfileGridAccounts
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
  // The Claude accounts, open under that group's heading.
  const [accountsOpen, setAccountsOpen] = useState(false)
  // Up on the next frame, and down again while PhoneProfileSelector's <SheetPresence> holds it after the
  // close, as the phone's other sheets do (lib/sheetMotion.tsx).
  const { phase, onTransitionEnd } = useSheetPhase()
  const [content, setContent] = useState<HTMLDivElement | null>(null)
  const [scrim, setScrim] = useState<HTMLDivElement | null>(null)

  const draftRef = useRef(draft)
  draftRef.current = draft
  const closedRef = useRef(false)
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
  // And Back closes it, as every phone layer does (lib/backDismiss): it opens over a thread or the new-thread
  // page, and Back without an entry of its own closed that page under it.
  useBackClosesLayer(true, phase === "leaving", () => close())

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
    // The row and the levels under it, as one.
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

  // The row a pick just unchecked, with the effort its levels showed, which they keep while they shut.
  const [leaving, setLeaving] = useState<{ key: string; effort: string } | null>(null)
  const checkedKey = draftGroup && draft.model ? `${draftGroup.id}\n${shownDraftModel}` : undefined
  useSheetSlide(content, scroller, checkedKey ?? "", LEVELS)
  const levelsId = useId()

  // A row checked by a tap opens its levels, which can land under the list's bottom edge: bring them up once
  // they have opened, since until then the row is not its full height.
  const pickedRef = useRef(false)
  const pick = (group: ProfileGridGroup, option: ProfileGridOption) => {
    const key = `${group.id}\n${option.model}`
    if (checkedKey && checkedKey !== key) setLeaving({ key: checkedKey, effort: draft.effort ?? "" })
    pickedRef.current = true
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
    }, LEVELS.duration)
    return () => window.clearTimeout(timer)
  }, [scroller, draft.provider, draft.model])

  // The level a model shows as picked: a Claude model run on its default ("") shows that default's level.
  const shownEffort = (option: ProfileGridOption, effort = draft.effort ?? "") =>
    effort === "" && option.allowDefaultEffort ? (option.defaultEffort ?? "") : effort

  const row = (group: ProfileGridGroup, option: ProfileGridOption, dim = false) => {
    // OpenCode's and Antigravity's configured model is checked on its own model's row.
    const checked = draft.provider === group.id && profileGridShownModel(group, draft.model) === option.model
    // One level is no choice, and none (an ACP agent) is the agent's own: either way, no levels.
    const choosable = option.efforts.length > 1
    // NO "DEFAULT" ROW. An OpenCode or Antigravity model lists "" (its own default) among its levels; here it
    // is no level checked, which is what it means, and tapping the checked level returns to it. A
    // model with no "" keeps one level checked, as a radio group does.
    const levels = option.efforts.filter((level) => level !== "")
    const clears = levels.length < option.efforts.length
    const leavingHere = leaving?.key === `${group.id}\n${option.model}` && !checked ? leaving : undefined
    const effort = shownEffort(option, leavingHere ? leavingHere.effort : undefined)
    const open = checked && choosable
    return (
      <div
        key={option.model}
        data-mobile-model-item={option.model}
        className={`transition-colors motion-reduce:transition-none ${open ? "bg-hover/50" : ""}`}
        style={{ transitionDuration: `${LEVELS.duration}ms` }}
      >
        <CheckRow
          checked={checked}
          data={{ "data-mobile-model-row": option.model }}
          onSelect={() => pick(group, option)}
          className={dim ? "text-[15px] text-fg/90" : "text-[15.5px] text-fg"}
        >
          <ModelName option={option} />
        </CheckRow>
        {choosable && (
          <Fold open={open} id={`${levelsId}-${group.id}-${option.model}`} timing={LEVELS}>
            {/* An effort that is none of the levels (an Antigravity model agy names no level for) checks none,
                and any level can be picked from it. */}
            <div
              role="radiogroup"
              aria-label={`Effort for ${option.label}`}
              data-mobile-effort-levels={open ? option.model : undefined}
              className="flex flex-wrap gap-2 px-[18px] pb-3.5 pt-0.5"
            >
              {levels.map((level) => {
                const on = level === effort
                return (
                  <button
                    key={level}
                    type="button"
                    role="radio"
                    aria-checked={on}
                    data-mobile-effort={level}
                    onMouseDown={(event) => event.preventDefault()}
                    // A tap on the checked chip clears it where the model has a default to return to, and is
                    // nothing otherwise: a checked chip can stand for a saved "" (shownEffort), and writing its
                    // level would hand a live thread off for a tap that changed nothing on screen.
                    onClick={() => {
                      if (on && !clears) return
                      setDraft((previous) => ({ ...previous, effort: on ? "" : level }))
                    }}
                    className={`relative inline-grid h-8 place-items-center rounded-full border px-3.5 text-[13.5px] after:absolute after:inset-x-0 after:-inset-y-1 after:content-[''] ${
                      on ? "border-fg bg-fg text-bg" : "border-border-strong text-fg/85 active:bg-hover"
                    }`}
                  >
                    {/* The checked chip's label is medium; an invisible medium copy holds every chip at that width,
                        so a pick never moves the chips after it. Petite caps sit on the baseline, under the line box's
                        center: lifted 0.06em, as they read 0.83px low without it (sans, 13.5px, dsf 2 and 3, 2026-12-01). */}
                    <span aria-hidden className="invisible col-start-1 row-start-1 font-medium">{effortLabel(level)}</span>
                    <span className={`col-start-1 row-start-1 -translate-y-[0.06em] ${on ? "font-medium" : ""}`}>{effortLabel(level)}</span>
                  </button>
                )
              })}
            </div>
          </Fold>
        )}
      </div>
    )
  }

  // The rows a group's list takes once open, under provider headings when it spans several providers, as
  // the desktop submenu heads them. Sticky, so a row sixty down a long list still says whose it is.
  const sectioned = (group: ProfileGridGroup, options: readonly ProfileGridOption[], dim: boolean) => {
    const { sections, headed } = profileGridSections(options)
    if (!headed) return options.map((option) => row(group, option, dim))
    return sections.map((section, index) => (
      <div key={section.label || `s${index}`} role="group" aria-label={section.label || undefined}>
        {section.label && (
          <div data-mobile-model-section={section.label} data-fold-sticky="" className="sticky top-0 z-[1] flex h-[30px] items-center bg-panel px-[18px] text-[12.5px] font-medium leading-4 text-muted">
            <span className="truncate">{section.label}</span>
          </div>
        )}
        {section.options.map((option) => row(group, option, dim))}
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
    <RadixDialog.Root open={phase !== "leaving"} onOpenChange={(open) => { if (!open) close() }}>
      {/* Drawn through its exit, closed (lib/sheetMotion keepMovedFocus). */}
      <RadixDialog.Portal forceMount>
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
          {/* The list reads in petite caps, as the desktop menu does (PROFILE_GRID_TYPOGRAPHY_CLASS); a status
              line is a sentence and keeps its case, as the desktop's notice does. */}
          <div ref={setScroller} data-scroll-view="one" data-mobile-model-list className="petite-caps min-h-0 flex-1 overflow-y-auto overscroll-contain scrollbar-none">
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
                <div className="flex items-center gap-2 px-[18px] py-2 text-[13px] text-muted [font-variant-caps:normal]">
                  {group.loading && <Loader2 aria-hidden size={13} className="shrink-0 animate-spin" />}
                  {group.loading ? "Loading models…" : group.notice}
                </div>
              )
              // The provider heads its group, with what the desktop menu writes beside its name.
              const groupAccounts = group.id === "claude" && !group.install ? accounts : undefined
              const claudeChosen = draft.provider === "claude"
              const heading = (
                <div data-mobile-model-group={group.id} className="flex items-center gap-2 px-[18px] pb-0.5 pt-3 text-[12.5px] font-medium leading-4 text-muted">
                  <span className={groupAccounts ? "shrink-0" : "min-w-0 truncate"}>{group.label}</span>
                  <GroupMarks group={group} permission={group.id === "claude" ? claudePermission : undefined} beside={groupAccounts !== undefined} />
                  {groupAccounts && <AccountToggle accounts={groupAccounts} chosen={claudeChosen} open={accountsOpen} onToggle={() => setAccountsOpen((was) => !was)} />}
                </div>
              )
              // An always-named agent this machine lacks: its install link where its models would be
              // (ProfileGridSelector InstallLinkRow).
              if (group.install) {
                // One font, the sheet's own; the command Frizz looks for is the desktop tooltip's to name.
                const body = group.install.homepage
                  ? (
                    <>
                      <span className="min-w-0 flex-1 truncate">Install</span>
                      <ArrowUpRight aria-hidden size={16} style={onCapBand(16)} className="shrink-0" />
                    </>
                  )
                  : <span className="min-w-0 flex-1 truncate">Not on PATH</span>
                const installRow = "flex min-h-[48px] w-full items-baseline gap-3 px-[18px] py-3 text-[15.5px] text-muted no-underline"
                return (
                  <div key={group.id} className={gi > 0 ? "border-t border-border" : ""}>
                    {heading}
                    {group.install.homepage
                      ? <a data-mobile-model-install={group.id} href={group.install.homepage} target="_blank" rel="noopener noreferrer" className={`${installRow} active:bg-hover`}>{body}</a>
                      : <div data-mobile-model-install={group.id} className={installRow}>{body}</div>}
                  </div>
                )
              }
              if (group.layout === "dropdown") {
                // The desktop trigger's model: the checked one when this group holds it, else the group's
                // configured model (ProfileGridDropdownRow).
                const chosen = draft.provider === group.id
                const shownModel = profileGridShownModel(group, chosen ? draft.model : group.options[0]?.model)
                const current = profileGridAllOptions(group).find((option) => option.model === shownModel) ?? listed[0]
                return (
                  <div key={group.id} className={gi > 0 ? "border-t border-border" : ""}>
                    {heading}
                    <button
                      type="button"
                      aria-expanded={open}
                      aria-label={`${group.label} models`}
                      data-mobile-model-dropdown={group.id}
                      onClick={toggle}
                      className="flex min-h-[48px] w-full items-center px-[18px] text-left active:bg-hover"
                    >
                      <span className={`flex min-w-0 flex-1 items-baseline gap-3 text-[15.5px] ${chosen ? "text-fg" : "text-fg/90"}`}>
                        <span className="min-w-0 flex-1 truncate">{current ? <ModelName option={current} /> : "Models"}</span>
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
                  {heading}
                  {/* An account another agent's thread cannot have is not offered: its list folds with the choice. */}
                  {groupAccounts && accountsOpen && claudeChosen && <AccountList accounts={groupAccounts} onDone={() => setAccountsOpen(false)} />}
                  <div role="radiogroup" aria-label={group.label}>
                    {listed.map((option) => row(group, option))}
                  </div>
                  {listedMore.length > 0 && (
                    <>
                      <button
                        type="button"
                        aria-expanded={open}
                        data-mobile-model-more={group.id}
                        onClick={toggle}
                        className="flex min-h-[44px] w-full items-center px-[18px] text-left active:bg-hover"
                      >
                        <span className="flex min-w-0 flex-1 items-baseline gap-3 text-[14px] text-muted">
                          <span className="min-w-0 flex-1 truncate">{group.moreLabel ?? "Other models"}</span>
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
              <div className="px-[18px] py-3 text-[14px] text-muted [font-variant-caps:normal]">No models available</div>
            )}
            {notInstalled.length > 0 && <NotInstalledSection agents={notInstalled} />}
          </div>
          {/* A thread whose model has a newer edition says so under the list, where it stays in view. */}
          {upgrade && (
            <div data-mobile-model-footer data-sheet-foot="" className="shrink-0 border-t border-border pt-2.5">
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

// The desktop menu's foot row (ProfileGridSelector NotInstalledRow) on the phone: the same line, folded
// like a group's "Other models", opening onto each agent linked to its install page.
function NotInstalledSection({ agents }: { agents: readonly NotInstalledAgent[] }) {
  const [open, setOpen] = useState(false)
  return (
    <div data-mobile-model-not-installed className="border-t border-border">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((was) => !was)}
        className="flex min-h-[44px] w-full items-center px-[18px] text-left active:bg-hover"
      >
        <span className="flex min-w-0 flex-1 items-baseline gap-3 text-[14px] text-muted">
          <span className="min-w-0 flex-1 truncate">{OTHER_AGENTS_LABEL}</span>
          <ChevronDown aria-hidden size={16} style={onCapBand(16)} className={`${CHEVRON_TRIM} shrink-0 transition-transform ${open ? "rotate-180" : ""}`} />
        </span>
      </button>
      {open && (
        <ul aria-label={`${OTHER_AGENTS_LABEL}, not installed`} className="pb-2">
          {agents.map((agent) => {
            const body = (
              <>
                <span className="min-w-0 flex-1 truncate">{agent.label}</span>
                <ArrowUpRight aria-hidden size={16} style={onCapBand(16)} className="shrink-0 text-muted" />
              </>
            )
            return (
              <li key={agent.id}>
                <a href={agent.homepage} target="_blank" rel="noopener noreferrer" className="flex min-h-[44px] w-full items-baseline gap-3 px-[18px] py-3 text-[15px] text-fg/90 no-underline active:bg-hover">{body}</a>
              </li>
            )
          })}
        </ul>
      )}
    </div>
  )
}

// WHICH ACCOUNT THE THREAD RUNS ON, where the desktop menu has it (ProfileGridSelector AccountControl): at the right
// end of the Claude heading, naming the account once there is one. The heading is 16px of text, so the target is
// drawn past it to 44px. Grayed, and in its place, while another agent is chosen. On a running thread it is text.
function AccountToggle({ accounts, chosen, open, onToggle }: { accounts: ProfileGridAccounts; chosen: boolean; open: boolean; onToggle: () => void }) {
  const { picked, onPick } = accounts
  if (!onPick) {
    return picked ? (
      <span data-mobile-model-account="" className="ml-auto flex min-w-0 items-baseline gap-2 font-normal">
        <span className="shrink-0">Account</span>
        <span className={`min-w-0 truncate text-fg/90 ${AS_WRITTEN}`}>{picked.name}</span>
      </span>
    ) : null
  }
  return (
    <button
      type="button"
      aria-expanded={open && chosen}
      aria-label={picked ? `Claude account, ${picked.name}` : "Claude account"}
      disabled={!chosen}
      data-mobile-model-account=""
      onClick={onToggle}
      className="relative ml-auto flex min-w-0 items-baseline gap-1 rounded text-left font-normal after:absolute after:-inset-x-2 after:-bottom-3 after:-top-4 after:content-[''] active:text-fg disabled:opacity-45"
    >
      <span className={`min-w-0 truncate ${picked ? `text-fg ${AS_WRITTEN}` : ""}`}>{picked?.name ?? "Account"}</span>
      <ChevronDown aria-hidden size={14} style={onCapBand(14)} className={`shrink-0 transition-transform ${open && chosen ? "rotate-180" : ""}`} />
    </button>
  )
}

// What it opens: the accounts, between the heading and the models, ruled off from them. A pick is kept as it is
// tapped and folds the list, where a model waits for Done: it is the draft's own, and writes nothing.
function AccountList({ accounts: { list, picked, onPick }, onDone }: { accounts: ProfileGridAccounts; onDone: () => void }) {
  const gone = picked && !list.some((account) => account.id === picked.id) ? picked : undefined
  const type = `text-[15px] text-fg/90 ${AS_WRITTEN}`
  const pick = (next: typeof picked) => () => {
    onPick?.(next)
    onDone()
  }
  return (
    <div role="radiogroup" aria-label="Claude account" className="mb-1 border-b border-border pb-1">
      <CheckRow checked={!picked} onSelect={pick(undefined)} className={type}>{SIGNED_IN_ACCOUNT_LABEL}</CheckRow>
      {list.map((account) => {
        const word = accountWord(account, false)
        return (
          <CheckRow key={account.id} checked={picked?.id === account.id} onSelect={pick({ id: account.id, name: account.label })} className={type} data={{ "data-mobile-account": account.id }}>
            {account.label}
            {word && <span className="pl-3 text-[13px] text-muted">{word}</span>}
          </CheckRow>
        )
      })}
      {gone && <CheckRow checked onSelect={pick(gone)} className={type}>{gone.name}</CheckRow>}
    </div>
  )
}

// An account's name is an email as often as not, so it is never set in the sheet's petite caps.
const AS_WRITTEN = "[font-variant-caps:normal]"

type ClaudePermission = "auto" | "bypassPermissions"

// What the desktop menu writes beside the provider's name, on the group's heading here. Under the group's last
// model it read as that model's caption.
//
// And THE MODE A NEW CLAUDE THREAD STARTS IN, read-only, right-justified on the Claude heading (2026-12-13). It
// sat under the project's name in the new-thread page's header until then (colinhacks/frizz#132), where it split
// the header's 56px into two targets, 28px for the project picker and 27px for itself. Here it sits with the
// models it applies to, as the desktop's selector sits joined to the model chip, and it reads the same whichever
// model is checked: it is the project's setting for Claude, not the checked model's. A signed-out Claude says
// "Not signed in" instead: no Claude thread can start until then, and at 320px the two marks truncated the
// heading's own name to "Clau…".
//
// Where the heading's right end is the account's (AccountToggle), the mode sits `beside` the name in the one word
// the desktop's selector has for it: the whole line and an account's name do not fit on one heading.
function GroupMarks({ group, permission, beside }: { group: ProfileGridGroup; permission?: ClaudePermission; beside?: boolean }) {
  return (
    <>
      {group.signedOut && <span data-mobile-model-signed-out className="shrink-0 text-[12.5px] font-normal text-muted">Not signed in</span>}
      {permission && !group.signedOut && (
        <span data-mobile-model-permission={permission === "bypassPermissions" ? "bypass" : "auto"} className={beside ? "shrink-0 font-normal" : "ml-auto shrink-0"}>
          {beside ? PERMISSION_SHORT[permission] : CLAUDE_LAUNCH_PERMISSION_LINE[permission]}
        </span>
      )}
      {/* Right-justified, as on the desktop menu. A missing agent says nothing beside its name: its Install row does. */}
      {group.experimental && <ExperimentalChip className="ml-auto shrink-0" />}
    </>
  )
}

/**
 * The phone's model chip ("Opus 5.5 · High ⌄") and the sheet behind it. Takes the grid selector's own
 * props, so every surface that renders a ProfileGridSelector gets the phone picker from the same call.
 */
export function PhoneProfileSelector({
  groups: currentGroups,
  value,
  pending,
  onValueChange,
  placeholder,
  ariaLabel,
  title,
  disabled = false,
  runningModelLabel,
  upgrade,
  notInstalled,
  onOpen,
  claudePermission,
  accounts,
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
  notInstalled?: readonly NotInstalledAgent[]
  onOpen?: () => void
  claudePermission?: ClaudePermission
  accounts?: ProfileGridAccounts
}) {
  const [open, setOpenState] = useState(false)
  const groups = useSteadyCodexRows(currentGroups, open)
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
  const chipAccount = profileGridChipAccount(accounts, value)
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
          onOpen?.()
        }}
        // 32px of chip, 44px of target. An even icon centers on the same pixel as the + and send arrow.
        className="relative inline-flex h-[32px] min-w-0 max-w-full shrink items-center gap-1 rounded-full border border-border-strong bg-bg px-[11px] text-[13.5px] font-medium text-fg after:absolute after:inset-x-0 after:-inset-y-[6px] after:content-[''] active:bg-hover disabled:opacity-45"
      >
        <span className="min-w-0 truncate">
          {name}
          {edition && <> <span className="text-edition">{edition}</span></>}
          {effort && ` · ${effort}`}
          {chipAccount && <span data-profile-account="" className="text-edition"> · {chipAccount}</span>}
        </span>
        {isPending
          ? <Loader2 aria-hidden size={14} className="shrink-0 animate-spin text-muted" />
          : <ChevronDown aria-hidden size={14} strokeWidth={2.4} className="shrink-0 text-muted" />}
      </button>
      <SheetPresence>
        {open && (
          <MobileModelSheet
            groups={groups}
            value={value}
            onValueChange={onValueChange}
            onClose={() => setOpen(false)}
            upgrade={upgrade}
            notInstalled={notInstalled}
            claudePermission={claudePermission}
            accounts={accounts}
          />
        )}
      </SheetPresence>
    </>
  )
}
