import * as RadixMenu from "@radix-ui/react-dropdown-menu"
import { ArrowUpRight, Check, ChevronDown, Loader2 } from "lucide-react"
import { useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from "react"
import {
  moveProfileGridSelection,
  PROFILE_GRID_CELL_CLASS,
  PROFILE_GRID_COMPACT_TYPOGRAPHY_CLASS,
  PROFILE_GRID_TYPOGRAPHY_CLASS,
  profileGridActiveKey,
  profileGridColumns,
  profileGridDisplayLabel,
  profileGridDisplayParts,
  profileGridListedMoreOptions,
  profileGridListedOptions,
  profileGridMorePickEffort,
  profileGridResolveSelection,
  profileGridSections,
  profileGridShownModel,
  profileGridSelectionFromKey,
  profileGridSelectionKey,
  profileGridSelectionKnown,
  profileGridTemplateColumns,
  type ProfileGridGroup,
  type ProfileGridOption,
  type ProfileGridMoveKey,
  type ProfileGridDisplayParts,
  type ProfileGridSelection,
  profileGridSelections,
} from "../lib/profileGrid.ts"
import { effortLabel } from "../lib/options.ts"
import { dismissOpenSelect, registerOpenSelect } from "../lib/selectOverlay.ts"
import { OPAQUE_PORTAL_SURFACE_Z, OPAQUE_SURFACE_BASE } from "../lib/overlaySurface.ts"
import { AgentSettingsPopover } from "./AgentSettingsPopover.tsx"
import { PhoneProfileSelector } from "./MobileModelSheet.tsx"
import { PROMPT_CONTROL_CELL, usePromptControlCell } from "./ui/PromptControlGroup.tsx"
import { ExperimentalChip } from "./ui/ExperimentalChip.tsx"
import { onCapBand } from "./ui/CheckRow.tsx"
import { useSteadyCodexRows } from "../hooks/useSteadyCodexRows.ts"
import { useIsMobile } from "../lib/mobile.ts"
import { OTHER_AGENTS_LABEL, type NotInstalledAgent } from "../lib/notInstalledAgents.ts"
import { accountWord } from "../lib/accountWord.ts"
import { SIGNED_IN_ACCOUNT_LABEL, profileGridChipAccount, type ProfileGridAccounts } from "../lib/threadAccounts.ts"

// The model column's label: the family word, then its version one step dimmer (maintainer 2026-09-24,
// picking candidate A of the version mockups). A label that does not END in its edition renders whole — never a guess.
function ModelLabel({ label, edition }: { label: string; edition?: string }) {
  const suffix = edition ? ` ${edition}` : ""
  if (!suffix || !label.endsWith(suffix)) return <>{label}</>
  return <>{label.slice(0, -suffix.length)} <span className="profile-grid-edition text-edition">{edition}</span></>
}

// The trigger's readout: the model, its version in the same dim ink as the menu's model column, then the
// effort — "Opus 5.5 › High" with the 5.5 grayed, in the dispatch composer and a running thread's alike.
function TriggerLabel({ name, edition, effort }: ProfileGridDisplayParts) {
  return (
    <>
      {name}
      {edition && <> <span className="profile-grid-edition text-edition">{edition}</span></>}
      {effort && ` › ${effort}`}
    </>
  )
}

// "Opus 5.5" must never break between the family and its version when a sentence wraps.
function unbroken(label: string): string {
  return label.replace(/ /g, "\u00a0")
}

/** A running Claude thread on an older edition of its family than the pinned runtime now resolves. The
 *  edition it runs is the trigger's own readout (`runningModelLabel`), so the row names only the target. */
export interface ProfileGridUpgrade {
  /** "Opus 5.5" — what the family resolves to now. */
  latest: string
  /** No live worker holds the old edition: the next turn starts on `latest` with nothing to do. */
  staged: boolean
  /** Why the upgrade cannot run right now (a turn in flight, background work), or null. */
  blockedReason: string | null
  pending: boolean
  onUpgrade: () => void
}

type ProfileGridSelectorProps = {
  groups: readonly ProfileGridGroup[]
  value?: Partial<ProfileGridSelection>
  pending?: Partial<ProfileGridSelection>
  onValueChange: (selection: ProfileGridSelection) => void
  placeholder?: string
  ariaLabel: string
  menuAriaLabel?: string
  title?: string
  disabled?: boolean
  compact?: boolean
  side?: "top" | "bottom"
  // EXACTLY ONE z utility for the portaled menu (see lib/overlaySurface.ts — two z-* classes on one
  // element resolve by CSS source order, not class order). Override only to clear a higher surface
  // the trigger lives inside, e.g. OPAQUE_PORTAL_SURFACE_ABOVE_DIALOG_Z inside the z-[200] Overlay.
  menuZClass?: string
  className?: string
  // A gear on each runtime's band opening that runtime's settings for NEW workers in this project
  // (AgentSettingsPopover) — never a promise to retune a running thread. The dispatch surfaces set it;
  // a live thread's own picker does not.
  agentSettings?: boolean
  // A running thread's readout names the edition its worker RUNS (profileGridDisplayLabel), and its menu
  // offers the move to the family's current edition — both only on a live thread's own picker.
  runningModelLabel?: string
  upgrade?: ProfileGridUpgrade
  // Draw the trigger as a form field, in the input's own dark fill and full border, for a selector that
  // stands alone on a panel's surface (the GitHub picker's settings) rather than in a row of controls.
  // The default transparent trigger with a half-strength border vanished into a popover's fill.
  field?: boolean
  // The agents Frizz can run that this machine has not installed (lib/notInstalledAgents.ts), named in one
  // quiet row at the menu's foot. The dispatch surfaces pass it; a live thread cannot change agent.
  notInstalled?: readonly NotInstalledAgent[]
  // Called each time the menu (or the phone's sheet) opens.
  onOpen?: () => void
  // The mode a new Claude thread in this project starts in, which the phone's sheet writes beside the Claude
  // heading. The new-thread box passes it; the desktop draws its own selector beside the chip and reads nothing here.
  claudePermission?: "auto" | "bypassPermissions"
  // Which Claude account the thread runs on: in the Claude group's heading, beside its gear. Absent, and so nowhere
  // on screen, unless the operator turned that choice on (lib/threadAccounts.ts) or the thread has one.
  accounts?: ProfileGridAccounts
}

// ONE selector, two presentations. Below the phone breakpoint the grid popover gives way to a chip and
// a bottom sheet (MobileModelSheet): the grid's six effort columns do not fit a 390px screen. Both write
// the same selection through the same `onValueChange`, so no call site knows which one it rendered — and
// a separate component per branch keeps each one's hooks its own when a window crosses the breakpoint.
export function ProfileGridSelector(props: ProfileGridSelectorProps) {
  return useIsMobile() ? <PhoneProfileSelector {...props} /> : <DesktopProfileGridSelector {...props} />
}

function DesktopProfileGridSelector({
  groups: currentGroups,
  value,
  pending,
  onValueChange,
  placeholder,
  ariaLabel,
  menuAriaLabel = "Choose model and effort",
  title,
  disabled = false,
  compact = false,
  side = "bottom",
  menuZClass = OPAQUE_PORTAL_SURFACE_Z,
  className = "",
  agentSettings = false,
  runningModelLabel,
  upgrade,
  field = false,
  notInstalled = [],
  onOpen,
  accounts,
}: ProfileGridSelectorProps) {
  const joined = usePromptControlCell()
  const [open, setOpen] = useState(false)
  const groups = useSteadyCodexRows(currentGroups, open)
  const [settingsGroup, setSettingsGroup] = useState<string | null>(null)
  const settingsGroupRef = useRef(settingsGroup)
  settingsGroupRef.current = settingsGroup
  const openRef = useRef(open)
  const disabledRef = useRef(disabled)
  const unregisterOpenRef = useRef<(() => void) | undefined>(undefined)
  const cellRefs = useRef(new Map<string, HTMLElement>())
  const committedKeyRef = useRef<string | undefined>(undefined)
  const columns = useMemo(() => profileGridColumns(groups), [groups])
  const selections = useMemo(() => profileGridSelections(groups), [groups])
  const typography = compact ? PROFILE_GRID_COMPACT_TYPOGRAPHY_CLASS : PROFILE_GRID_TYPOGRAPHY_CLASS
  const triggerInteraction = disabled
    ? "cursor-not-allowed opacity-45"
    : field
      ? "cursor-pointer transition-colors hover:border-border-strong hover:text-fg"
      : "cursor-pointer transition-colors hover:bg-hover-strong hover:text-fg"
  const frame = joined
    ? `${PROMPT_CONTROL_CELL} bg-transparent text-muted data-[state=open]:bg-hover-strong`
    : field
      // 2px less on the right: the chevron's own box carries ~2px of empty space past its ink, so equal
      // padding drew 12.8px of air after it against 11.3px before the first letter.
      ? "h-[30px] rounded-md border border-border bg-bg pl-2.5 pr-2 text-fg/85 data-[state=open]:border-border-strong data-[state=open]:text-fg"
      : "rounded-md border border-border/50 bg-transparent px-2 py-1 text-muted data-[state=open]:bg-hover-strong"
  const known = profileGridSelectionKnown(groups, value)
  // Follows an alias (e.g. bare `antigravity:`) to its listed row and maps an omitted default effort onto
  // that row's `defaultEffort` so the model's running cell wears the selection ring.
  const currentKey = profileGridActiveKey(groups, value)
  const chipAccount = profileGridChipAccount(accounts, value)
  const pendingLabel = pending?.model || pending?.effort
    ? profileGridDisplayLabel(groups, pending, "Pending profile")
    : undefined
  openRef.current = open
  disabledRef.current = disabled

  function closeFromRegistry() {
    setSettingsGroup(null)
    openRef.current = false
    unregisterOpenRef.current = undefined
    setOpen(false)
  }

  // Escape peels ONE layer: the agent-settings panel if it is open, else the menu. A Select open
  // INSIDE that panel registered itself after this menu did, so `dismissOpenSelect` closes it and
  // nothing else — the keydown handler below checks the registry before touching a layer of its own.
  function dismissTopLayer() {
    if (settingsGroupRef.current) {
      settingsGroupRef.current = null
      setSettingsGroup(null)
      unregisterOpenRef.current = registerOpenSelect(dismissTopLayer)
    } else closeFromRegistry()
  }

  useLayoutEffect(() => {
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key !== "Escape" || !openRef.current || disabledRef.current) return
      event.preventDefault()
      event.stopPropagation()
      event.stopImmediatePropagation()
      // The registry holds whichever layer opened LAST — this menu's own entry (its dismiss is
      // dismissTopLayer) or a Select inside the settings panel. Either way one press, one layer.
      if (dismissOpenSelect()) return
      unregisterOpenRef.current?.()
      dismissTopLayer()
    }
    window.addEventListener("keydown", onKeyDown, { capture: true })
    return () => window.removeEventListener("keydown", onKeyDown, { capture: true })
  }, [])

  useLayoutEffect(() => {
    if (!disabled || !open) return
    unregisterOpenRef.current?.()
    closeFromRegistry()
  }, [disabled, open])

  useLayoutEffect(() => () => unregisterOpenRef.current?.(), [])

  // A pointer selection also reaches RadioGroup's onValueChange. Clear the one-event guard once
  // its controlled value has caught up, so keyboard activation remains available while one click
  // can never enqueue two preference writes.
  useLayoutEffect(() => {
    if (currentKey === committedKeyRef.current) committedKeyRef.current = undefined
  }, [currentKey])

  function commitSelection(picked: ProfileGridSelection) {
    const selection = profileGridResolveSelection(groups, picked)
    const key = profileGridSelectionKey(selection)
    if (committedKeyRef.current === key) return
    committedKeyRef.current = key
    onValueChange(selection)
  }

  function handleCellKeyDown(event: KeyboardEvent<HTMLElement>, current: ProfileGridSelection) {
    if (!["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End"].includes(event.key)) return
    const next = moveProfileGridSelection(groups, current, event.key as ProfileGridMoveKey)
    if (!next) return
    event.preventDefault()
    event.stopPropagation()
    cellRefs.current.get(profileGridSelectionKey(next))?.focus()
  }

  return (
    <RadixMenu.Root
      modal={false}
      open={open}
      onOpenChange={(next) => {
        unregisterOpenRef.current?.()
        unregisterOpenRef.current = undefined
        openRef.current = next
        setOpen(next)
        if (next) {
          unregisterOpenRef.current = registerOpenSelect(dismissTopLayer)
          for (const group of groups) if (group.layout !== "dropdown") group.onRequestOptions?.()
          onOpen?.()
        } else setSettingsGroup(null)
      }}
    >
      <RadixMenu.Trigger asChild disabled={disabled}>
        <button
          type="button"
          aria-label={ariaLabel}
          aria-invalid={!known && Boolean(value?.model || value?.effort) ? true : undefined}
          aria-description={pendingLabel ? `Pending ${pendingLabel}` : undefined}
          title={title}
          data-profile-known={known ? "true" : "false"}
          data-profile-pending={pendingLabel ? "true" : undefined}
          className={`profile-grid-trigger group inline-flex min-w-0 max-w-full items-center gap-[3px] ${frame} text-left outline-none ${triggerInteraction} ${className} ${typography}`}
        >
          {/* Lifted a pixel, as the permission picker's value is (`.select-trigger-readout`): petite caps sit on the
              baseline, so their ink rode 1.2px below the caret and the marks on this line. The cap band it was once
              measured against is 8.7px tall where these letters are 7.5px. Standalone, its 3px box gap paints 6.69px
              of ink to the chevron; in a PromptControlGroup there is no chevron, and the gap is the spinner's. */}
          <span className={`profile-grid-value relative -top-px min-w-0 truncate text-left ${chipAccount ? "" : "flex-1"} ${typography}`}>
            <TriggerLabel {...profileGridDisplayParts(groups, value, placeholder, runningModelLabel)} />
          </span>
          {chipAccount && <AccountReadout name={chipAccount} />}
          {pendingLabel && <Loader2 aria-hidden="true" size={compact ? 10 : 11} className="shrink-0 animate-spin text-muted-65" />}
          {!joined && <ChevronDown aria-hidden="true" size={compact ? 11 : 13} className="shrink-0 text-fg/65 transition-transform group-data-[state=open]:rotate-180" />}
        </button>
      </RadixMenu.Trigger>
      <RadixMenu.Portal>
        <RadixMenu.Content
          data-scroll-view="one"
          aria-label={menuAriaLabel}
          align="start"
          side={side}
          sideOffset={5}
          collisionPadding={8}
          onEscapeKeyDown={(event) => event.stopPropagation()}
          // While the agent-settings panel is open it owns every outside interaction: it is modal, so
          // this menu's layer has its pointer events disabled anyway, and a focus wander into a Select
          // the panel opened must not read as leaving the menu.
          onInteractOutside={(event) => {
            if (settingsGroupRef.current) event.preventDefault()
            else if (event.target instanceof Element && event.target.closest("[data-agent-settings-menu]")) event.preventDefault()
          }}
          className={`profile-grid-menu ${menuZClass} ${OPAQUE_SURFACE_BASE} max-h-[min(480px,var(--radix-dropdown-menu-content-available-height))] max-w-[calc(100vw-1rem)] overflow-auto rounded-lg p-1.5 ${typography}`}
        >
          {groups.map((group) => (
            <RadixMenu.Group key={group.id}>
              {group.label && (
                <div className="profile-grid-header sticky left-0 flex items-baseline justify-between gap-4 px-1.5 pb-1 pt-1 first:pt-0.5">
                  <RadixMenu.Label className="flex items-baseline gap-1.5 text-left font-medium tracking-[0.07em] text-muted-55">
                    {group.label}
                    {/* A signed-out provider's models were listed like any other's, and the first sign of
                        it was the sign-in at Send. In the heading's own line and its own small capitals,
                        at the regular weight, so the name stays the louder of the two. In ordinary case
                        the note stood taller than the name it annotates. */}
                    {group.signedOut && (
                      <span data-profile-grid-signed-out className="font-normal">
                        <span aria-hidden="true">· </span>Not signed in
                      </span>
                    )}
                  </RadixMenu.Label>
                  {/* At the heading's far end, where Claude Code's and Codex's settings gear sits (2026-12-08). */}
                  {group.experimental && <ExperimentalChip className="ml-auto shrink-0" />}
                  {(group.id === "claude" || group.id === "codex") && (
                    <div className="ml-auto flex min-w-0 items-baseline gap-1.5">
                      {group.id === "claude" && !group.install && accounts && (
                        <AccountControl
                          accounts={accounts}
                          chosen={value?.provider === "claude"}
                          typography={typography}
                          menuZClass={menuZClass}
                          onDone={() => {
                            unregisterOpenRef.current?.()
                            closeFromRegistry()
                          }}
                        />
                      )}
                      {agentSettings && (
                        <AgentSettingsPopover
                          backend={group.id}
                          open={settingsGroup === group.id}
                          onOpenChange={(next) => setSettingsGroup(next ? group.id : null)}
                        />
                      )}
                    </div>
                  )}
                </div>
              )}
              {group.install ? (
                <InstallLinkRow label={group.label} install={group.install} typography={typography} />
              ) : group.layout === "dropdown" ? (
                <ProfileGridDropdownRow
                  group={group}
                  value={value}
                  typography={typography}
                  menuZClass={menuZClass}
                  onPick={(selection) => {
                    commitSelection(selection)
                    unregisterOpenRef.current?.()
                    closeFromRegistry()
                  }}
                />
              ) : (() => {
                const listedOptions = profileGridListedOptions(group)
                const listedMore = profileGridListedMoreOptions(group)
                return (
                <>
                {listedOptions.length > 0 && (
                <RadixMenu.RadioGroup
                  value={currentKey}
                  // RadioGroup keeps keyboard selection semantic. Pointer activation also commits
                  // from RadioItem's own select event below, before DropdownMenu tears this
                  // controlled subtree down during dismissal.
                  onValueChange={(key) => {
                    const selection = profileGridSelectionFromKey(groups, key)
                    if (selection) commitSelection(selection)
                  }}
                >
                  {listedOptions.map((option) => (
                    <div
                      key={option.model}
                      data-profile-grid-row={option.model}
                      // `w-max`, not `min-w-max`: a stretched row hands its leftover width to its own
                      // `auto` tracks, so a row shorter or narrower than the widest one slid every cell
                      // in it out of line with the rows above. Sized to its content, a row has no
                      // leftover to spread, and each column lands where its content puts it.
                      className="grid w-max items-center gap-1 py-0.5"
                      style={{ gridTemplateColumns: profileGridTemplateColumns(columns.length) }}
                    >
                      <span className={`profile-grid-model-label min-w-0 max-w-[9.5rem] truncate px-1.5 text-left text-muted ${typography}`} title={option.label}>
                        <ModelLabel label={option.label} edition={option.edition} />
                      </span>
                      {option.efforts.length === 0 && (() => {
                        // A row with NO effort axis — an ACP agent runs on whatever model and effort its
                        // own CLI is configured for — is one cell spanning every effort column, keyed
                        // on `effort: ""` (profileGridOptionEfforts). "Default" is the honest label:
                        // Frizz sets nothing, the agent's own defaults apply.
                        const selection = { provider: group.id, model: option.model, effort: "" }
                        const key = profileGridSelectionKey(selection)
                        return (
                          <RadixMenu.RadioItem
                            key="default"
                            value={key}
                            ref={(node) => {
                              if (node) cellRefs.current.set(key, node)
                              else cellRefs.current.delete(key)
                            }}
                            onKeyDown={(event) => handleCellKeyDown(event, selection)}
                            onSelect={(event) => {
                              event.preventDefault()
                              commitSelection(selection)
                              unregisterOpenRef.current?.()
                              closeFromRegistry()
                            }}
                            aria-label={`${option.label}, the agent's own defaults`}
                            title={`${option.label} › the agent's own model and effort`}
                            className={PROFILE_GRID_CELL_CLASS}
                            style={{ gridColumn: "2 / -1", justifySelf: "start" }}
                          >
                            <span className="grid">
                              <span aria-hidden="true" className="invisible col-start-1 row-start-1 font-medium">Default</span>
                              <span className="col-start-1 row-start-1">Default</span>
                            </span>
                          </RadixMenu.RadioItem>
                        )
                      })()}
                      {option.efforts.length > 0 && columns.map((column) => {
                        // A column can hold more than one effort name — "ultra" and "ultracode" share the
                        // ceiling — so take whichever name this model actually offers.
                        const effort = column.find((candidate) => option.efforts.includes(candidate))
                        // An unsupported cell still has to HOLD ITS COLUMN. Each row is its own grid, so a
                        // column that renders nothing here collapses and every cell to its right slides
                        // left, out of line with the rows above (already true of any codex row with fewer
                        // levels, and of Haiku, which cannot honour the ceiling). Ghosting the label keeps
                        // the column exactly as wide as it is everywhere else — and the widest name in it,
                        // since one column can hold two ("Ultra" beside "Ultracode").
                        const widest = column.reduce((a, b) => (effortLabel(b).length > effortLabel(a).length ? b : a))
                        if (!effort) {
                          return (
                            // Same box as a real cell (border + padding + type), just invisible — a
                            // ghost that is 2px narrower still drags the column out of true.
                            <span
                              key={widest}
                              aria-hidden="true"
                              className={`invisible cursor-default border border-transparent px-1 text-left font-medium ${typography}`}
                            >
                              {effortLabel(widest)}
                            </span>
                          )
                        }
                        const selection = { provider: group.id, model: option.model, effort }
                        const key = profileGridSelectionKey(selection)
                        return (
                          <RadixMenu.RadioItem
                            key={effort}
                            value={key}
                            ref={(node) => {
                              if (node) cellRefs.current.set(key, node)
                              else cellRefs.current.delete(key)
                            }}
                            onKeyDown={(event) => handleCellKeyDown(event, selection)}
                            onSelect={(event) => {
                              // Radix dismisses a DropdownMenu as part of selection. Commit this
                              // pointer path first and own the close, otherwise a controlled menu
                              // can close with its RadioGroup callback already unmounted.
                              event.preventDefault()
                              commitSelection(selection)
                              unregisterOpenRef.current?.()
                              closeFromRegistry()
                            }}
                            aria-label={`${option.label}, ${effortLabel(effort)} effort`}
                            title={`${option.label} › ${effortLabel(effort)}`}
                            className={PROFILE_GRID_CELL_CLASS}
                          >
                            <span className="grid">
                              {/* A checked cell sets its label in `font-medium`, which is 0.82px wider
                                  here — enough to push every cell to its right along the moment the
                                  selection moves, now that a cell is only as wide as its word. Stack an
                                  invisible copy at the heavier weight in the same grid cell so the cell
                                  always reserves its widest state and never resizes. The unchecked word
                                  is centered over that copy, so the slack splits either side instead of
                                  all trailing it. Measured 2026-12-01 on a Claude row at 701px, the
                                  column ink gaps ran 15.96-18px with the word at the start and
                                  16.46-17.75px centered. */}
                              <span aria-hidden="true" className="invisible col-start-1 row-start-1 font-medium">{effortLabel(effort)}</span>
                              <span className="col-start-1 row-start-1 justify-self-center">{effortLabel(effort)}</span>
                            </span>
                          </RadixMenu.RadioItem>
                        )
                      })}
                    </div>
                  ))}
                </RadixMenu.RadioGroup>
                )}
                {group.loading && listedOptions.length === 0 && (
                  <div className="flex items-center gap-1.5 px-1.5 py-1 text-muted-60">
                    <Loader2 aria-hidden="true" size={11} className="animate-spin" />
                    Loading models…
                  </div>
                )}
                {group.notice && (
                  <div className="w-0 min-w-full px-1.5 py-1 text-muted-60 [font-variant-caps:normal]">
                    {group.notice}
                  </div>
                )}
                {listedMore.length > 0 && (
                  <ProfileGridMoreRow
                    group={group}
                    options={listedMore}
                    value={value}
                    typography={typography}
                    menuZClass={menuZClass}
                    onPick={(selection) => {
                      commitSelection(selection)
                      unregisterOpenRef.current?.()
                      closeFromRegistry()
                    }}
                  />
                )}
                </>
                )
              })()}
              {group !== groups.at(-1) && <RadixMenu.Separator className="my-1 h-px bg-border" />}
            </RadixMenu.Group>
          ))}
          {selections.length === 0 && (
            <div className="px-2 py-1.5 text-muted-60">No profiles available</div>
          )}
          {notInstalled.length > 0 && (
            <>
              <RadixMenu.Separator className="my-1 h-px bg-border" />
              <NotInstalledRow agents={notInstalled} typography={typography} />
            </>
          )}
          {upgrade && (
            <>
              <RadixMenu.Separator className="my-1 h-px bg-border" />
              {/* `w-0 min-w-full`: the effort grid sets the menu's width and this row fills it, wrapping its
                  sentence rather than widening the menu to fit it on one line. */}
              <div data-profile-grid-upgrade="" className="flex w-0 min-w-full items-center gap-2 px-1.5 py-0.5">
                {/* `text-balance`: the sentence wraps at the menu's width, and unbalanced it left one word
                    alone on its second line. */}
                <span className="min-w-0 flex-1 text-balance text-muted">
                  {upgrade.staged
                    ? `This thread will upgrade to ${unbroken(upgrade.latest)} on its next turn`
                    : `This thread will auto-upgrade to ${unbroken(upgrade.latest)} after its next compaction`}
                </span>
                {!upgrade.staged && (
                  <RadixMenu.Item
                    disabled={upgrade.blockedReason !== null || upgrade.pending}
                    onSelect={(event) => {
                      event.preventDefault()
                      upgrade.onUpgrade()
                      unregisterOpenRef.current?.()
                      closeFromRegistry()
                    }}
                    title={upgrade.blockedReason
                      ?? `Restart this thread's worker on ${upgrade.latest}. The conversation resumes from disk on the next turn; the prompt cache is re-read once.`}
                    className={`flex h-6 shrink-0 cursor-pointer select-none items-center rounded border border-border bg-transparent px-1.5 text-fg outline-none transition-colors data-[highlighted]:bg-panel-2 data-[highlighted]:outline data-[highlighted]:outline-1 data-[highlighted]:outline-offset-1 data-[highlighted]:outline-fg/55 data-[disabled]:cursor-not-allowed data-[disabled]:opacity-45 ${typography}`}
                  >
                    Upgrade now
                  </RadixMenu.Item>
                )}
              </div>
            </>
          )}
        </RadixMenu.Content>
      </RadixMenu.Portal>
    </RadixMenu.Root>
  )
}

// A DROPDOWN group's band in the menu (lib/profileGrid.ts `layout`): its model and its level as two
// dropdowns under the heading, where a grid group has a row per model. OpenCode is the one such group,
// with every model of every provider the person's OpenCode holds keys for, and per-model levels the
// grid's columns cannot hold (lib/opencodeProfile.ts).
//
// RADIX SUBMENUS, not the app's Select. A Select is a menu of its own, and inside this one it closed the
// moment the pointer left its trigger for its list: Radix focuses the outer menu's content when the pointer
// leaves an item, which a second menu reads as focus moving outside it (AgentSettingsPopover hit the same,
// for a popover). A submenu is part of this menu: the pointer's path to it is allowed for, the arrow keys
// reach it, and a pick commits and closes the whole menu exactly as a grid cell does.
function ProfileGridDropdownRow({ group, value, typography, menuZClass, onPick }: {
  group: ProfileGridGroup
  value?: Partial<ProfileGridSelection>
  typography: string
  menuZClass: string
  onPick: (selection: ProfileGridSelection) => void
}) {
  const chosen = value?.provider === group.id
  // The bare configured model shows as its own model's row (profileGridListedOptions).
  const listed = profileGridListedOptions(group)
  const shownModel = profileGridShownModel(group, chosen ? value?.model : group.options[0]?.model)
  const option = group.options.find((candidate) => candidate.model === shownModel) ?? listed[0]
  if (!option) return null
  const effort = chosen && option.efforts.includes(value?.effort ?? "") ? value?.effort ?? "" : ""
  const levels = option.efforts.length > 1 || option.efforts.some(Boolean)
  // The chosen group's two dropdowns wear the checked cell's look, so the band says it is what runs. Through
  // a `data-chosen` variant, as the cell's is through `data-[state=checked]`: a plain `border-accent/70` loses
  // to the cell's own `border-transparent` and `text-muted`, and drew a dim olive box with grey text.
  const chosenAttr = chosen ? { "data-chosen": "" } : {}
  // A provider heading only sorts a list of several: with one provider it would repeat the band's own.
  const { sections, headed: providerHeadings } = profileGridSections(listed)
  const subContent = `profile-grid-submenu ${menuZClass} ${OPAQUE_SURFACE_BASE} max-h-[min(320px,var(--radix-dropdown-menu-content-available-height))] min-w-[11rem] max-w-[min(20rem,calc(100vw-1rem))] overflow-y-auto rounded-lg p-1 ${typography}`
  const item = `relative flex w-full min-w-0 cursor-pointer select-none items-center gap-1.5 overflow-hidden rounded-md py-1 pl-2 pr-7 text-left text-muted outline-none data-[highlighted]:bg-panel-2 data-[highlighted]:text-fg data-[state=checked]:font-medium data-[state=checked]:text-fg ${typography}`
  const trigger = `profile-grid-dropdown ${PROFILE_GRID_CELL_CLASS} gap-[3px] data-[state=open]:border-border data-[state=open]:bg-panel-2 data-[state=open]:text-fg data-[chosen]:border-accent/70 data-[chosen]:bg-accent/10 data-[chosen]:font-medium data-[chosen]:text-fg data-[chosen]:inset-ring data-[chosen]:inset-ring-accent/90`
  const indicator = (
    <RadixMenu.ItemIndicator className="pointer-events-none absolute right-2 top-1/2 inline-flex -translate-y-1/2 items-center text-accent">
      <Check size={13} />
    </RadixMenu.ItemIndicator>
  )
  return (
    <div data-profile-grid-dropdowns={group.id} className="flex w-max max-w-full items-center gap-1 py-0.5">
      <RadixMenu.Sub onOpenChange={(open) => { if (open) group.onRequestOptions?.() }}>
        <RadixMenu.SubTrigger
          aria-label={`${group.label} model`}
          {...chosenAttr}
          title={option.label}
          className={`${trigger} max-w-[15rem]`}
        >
          <span className="min-w-0 truncate">{option.label}</span>
          <ChevronDown aria-hidden="true" size={12} className="shrink-0 text-fg/65" />
        </RadixMenu.SubTrigger>
        <RadixMenu.Portal>
          <RadixMenu.SubContent data-scroll-view="one" sideOffset={6} alignOffset={-4} collisionPadding={8} aria-label={`${group.label} models`} className={subContent}>
            <RadixMenu.RadioGroup value={option.model}>
              {sections.map((section, index) => (
                <RadixMenu.Group key={section.label || `s${index}`}>
                  {index > 0 && !providerHeadings && <RadixMenu.Separator className="mx-1 my-1 h-px bg-border" />}
                  {section.label && providerHeadings && (
                    <RadixMenu.Label className="truncate px-2 pb-0.5 pt-2 text-left font-medium tracking-[0.07em] text-muted-55">{section.label}</RadixMenu.Label>
                  )}
                  {section.options.map((candidate) => (
                    <RadixMenu.RadioItem
                      key={candidate.model}
                      value={candidate.model}
                      textValue={candidate.label}
                      title={candidate.model}
                      // Keeps the level when the new model offers it, else the model's own default.
                      onSelect={(event) => {
                        event.preventDefault()
                        onPick({ provider: group.id, model: candidate.model, effort: candidate.efforts.includes(effort) ? effort : "" })
                      }}
                      className={item}
                    >
                      <span className="min-w-0 truncate">{candidate.label}</span>
                      {indicator}
                    </RadixMenu.RadioItem>
                  ))}
                </RadixMenu.Group>
              ))}
            </RadixMenu.RadioGroup>
            {group.loading && <div className="flex items-center gap-1.5 px-2 py-1 text-muted-60"><Loader2 aria-hidden="true" size={11} className="animate-spin" />Loading models…</div>}
            {group.notice && <div className="w-0 min-w-full px-2 py-1 text-muted-60 [font-variant-caps:normal]">{group.notice}</div>}
          </RadixMenu.SubContent>
        </RadixMenu.Portal>
      </RadixMenu.Sub>
      {levels && (
        <RadixMenu.Sub>
          <RadixMenu.SubTrigger aria-label={`${group.label} reasoning level`} title="This model's reasoning level, in its own words" className={trigger} {...chosenAttr}>
            <span className="min-w-0 truncate">{effortLabel(effort)}</span>
            <ChevronDown aria-hidden="true" size={12} className="shrink-0 translate-y-[0.5px] text-fg/65" />
          </RadixMenu.SubTrigger>
          <RadixMenu.Portal>
            <RadixMenu.SubContent data-scroll-view="one" sideOffset={6} alignOffset={-4} collisionPadding={8} aria-label={`${group.label} reasoning levels`} className={subContent}>
              <RadixMenu.RadioGroup value={effort || "__default__"}>
                {option.efforts.map((level) => (
                  <RadixMenu.RadioItem
                    key={level || "__default__"}
                    value={level || "__default__"}
                    onSelect={(event) => {
                      event.preventDefault()
                      onPick({ provider: group.id, model: option.model, effort: level })
                    }}
                    className={item}
                  >
                    <span className="min-w-0 truncate">{effortLabel(level)}</span>
                    {indicator}
                  </RadixMenu.RadioItem>
                ))}
              </RadixMenu.RadioGroup>
            </RadixMenu.SubContent>
          </RadixMenu.Portal>
        </RadixMenu.Sub>
      )}
    </div>
  )
}

// A grid group's fallback submenu row (e.g. Antigravity's Orchestrator and third-party models). Quiet
// when a native grid model is chosen ("Other models ⌄"); wears the chosen model's name, selection ring,
// and an optional reasoning-level submenu when one of these fallback models is selected.
function ProfileGridMoreRow({ group, options, value, typography, menuZClass, onPick }: {
  group: ProfileGridGroup
  options: readonly ProfileGridOption[]
  value?: Partial<ProfileGridSelection>
  typography: string
  menuZClass: string
  onPick: (selection: ProfileGridSelection) => void
}) {
  const chosenGroup = value?.provider === group.id
  const shownModel = chosenGroup ? profileGridShownModel(group, value?.model) : undefined
  const active = shownModel ? options.find((candidate) => candidate.model === shownModel) : undefined
  const effort = active && active.efforts.includes(value?.effort ?? "") ? value?.effort ?? "" : ""
  const levels = Boolean(active && (active.efforts.length > 1 || active.efforts.some(Boolean)))
  const chosenAttr = active ? { "data-chosen": "" } : {}
  const { sections, headed: sectionHeadings } = profileGridSections(options)
  const subContent = `profile-grid-submenu ${menuZClass} ${OPAQUE_SURFACE_BASE} max-h-[min(320px,var(--radix-dropdown-menu-content-available-height))] min-w-[11rem] max-w-[min(20rem,calc(100vw-1rem))] overflow-y-auto rounded-lg p-1 ${typography}`
  const item = `relative flex w-full min-w-0 cursor-pointer select-none items-center gap-1.5 overflow-hidden rounded-md py-1 pl-2 pr-7 text-left text-muted outline-none data-[highlighted]:bg-panel-2 data-[highlighted]:text-fg data-[state=checked]:font-medium data-[state=checked]:text-fg ${typography}`
  const trigger = `profile-grid-dropdown ${PROFILE_GRID_CELL_CLASS} gap-[3px] data-[state=open]:border-border data-[state=open]:bg-panel-2 data-[state=open]:text-fg data-[chosen]:border-accent/70 data-[chosen]:bg-accent/10 data-[chosen]:font-medium data-[chosen]:text-fg data-[chosen]:inset-ring data-[chosen]:inset-ring-accent/90`
  const indicator = (
    <RadixMenu.ItemIndicator className="pointer-events-none absolute right-2 top-1/2 inline-flex -translate-y-1/2 items-center text-accent">
      <Check size={13} />
    </RadixMenu.ItemIndicator>
  )
  const triggerText = active ? active.label : (group.moreLabel ?? "Other models")
  return (
    <div data-profile-grid-more={group.id} className="flex w-max max-w-full items-center gap-1 py-0.5 pl-[1px]">
      <RadixMenu.Sub>
        <RadixMenu.SubTrigger
          aria-label={`${group.label} ${group.moreLabel ?? "other models"}`}
          {...chosenAttr}
          title={active ? active.label : `Additional models offered by ${group.label}`}
          className={`${trigger} max-w-[15rem] ${active ? "" : "text-muted-65"}`}
        >
          <span className="min-w-0 truncate">
            {active ? <ModelLabel label={active.label} edition={active.edition} /> : triggerText}
          </span>
          {/* Lowered 0.5px: petite-caps text sits slightly below box centre, so the chevron measured -0.6px high (dark/light, dsf 2). */}
          <ChevronDown aria-hidden="true" size={12} className="shrink-0 translate-y-[0.5px] text-fg/55" />
        </RadixMenu.SubTrigger>
        <RadixMenu.Portal>
          <RadixMenu.SubContent data-scroll-view="one" sideOffset={6} alignOffset={-4} collisionPadding={8} aria-label={`${group.label} ${group.moreLabel ?? "other models"}`} className={subContent}>
            <RadixMenu.RadioGroup value={active?.model ?? ""}>
              {sections.map((section, index) => (
                <RadixMenu.Group key={section.label || `s${index}`}>
                  {index > 0 && !sectionHeadings && <RadixMenu.Separator className="mx-1 my-1 h-px bg-border" />}
                  {section.label && sectionHeadings && (
                    <RadixMenu.Label className="truncate px-2 pb-0.5 pt-2 text-left font-medium tracking-[0.07em] text-muted-55">{section.label}</RadixMenu.Label>
                  )}
                  {section.options.map((candidate) => (
                    <RadixMenu.RadioItem
                      key={candidate.model}
                      value={candidate.model}
                      textValue={candidate.label}
                      title={candidate.model}
                      onSelect={(event) => {
                        event.preventDefault()
                        onPick({
                          provider: group.id,
                          model: candidate.model,
                          effort: profileGridMorePickEffort(candidate, active, value?.effort, chosenGroup),
                        })
                      }}
                      className={item}
                    >
                      <span className="min-w-0 truncate"><ModelLabel label={candidate.label} edition={candidate.edition} /></span>
                      {indicator}
                    </RadixMenu.RadioItem>
                  ))}
                </RadixMenu.Group>
              ))}
            </RadixMenu.RadioGroup>
          </RadixMenu.SubContent>
        </RadixMenu.Portal>
      </RadixMenu.Sub>
      {levels && active && (
        <RadixMenu.Sub>
          <RadixMenu.SubTrigger aria-label={`${group.label} reasoning level`} title="This model's reasoning level, in its own words" className={trigger} {...chosenAttr}>
            <span className="min-w-0 truncate">{effortLabel(effort)}</span>
            <ChevronDown aria-hidden="true" size={12} className="shrink-0 translate-y-[0.5px] text-fg/65" />
          </RadixMenu.SubTrigger>
          <RadixMenu.Portal>
            <RadixMenu.SubContent data-scroll-view="one" sideOffset={6} alignOffset={-4} collisionPadding={8} aria-label={`${group.label} reasoning levels`} className={subContent}>
              <RadixMenu.RadioGroup value={effort || "__default__"}>
                {active.efforts.map((level) => (
                  <RadixMenu.RadioItem
                    key={level || "__default__"}
                    value={level || "__default__"}
                    onSelect={(event) => {
                      event.preventDefault()
                      onPick({ provider: group.id, model: active.model, effort: level })
                    }}
                    className={item}
                  >
                    <span className="min-w-0 truncate">{effortLabel(level)}</span>
                    {indicator}
                  </RadixMenu.RadioItem>
                ))}
              </RadixMenu.RadioGroup>
            </RadixMenu.SubContent>
          </RadixMenu.Portal>
        </RadixMenu.Sub>
      )}
    </div>
  )
}

// An account's name is an email as often as not, so it is never set in the menu's petite caps. This goes on the text
// itself: on the element that also carries the menu's type class, that class wins.
const AS_WRITTEN = "[font-variant-caps:normal]"

// The account picked for this thread, after the model and effort on the trigger: only when there is one, so a
// trigger without it reads exactly as it always has. It gives way before the model does, down to a few
// letters, because in a narrow sidebar the model and effort are what the trigger is for: it takes the room the
// label otherwise grows into, and nearly all of the shrinking.
function AccountReadout({ name }: { name: string }) {
  return (
    <span data-profile-account="" title={`Starts on ${name}`} className={`relative -top-px min-w-[3ch] flex-[1_1000_auto] truncate pl-1 text-left text-edition ${AS_WRITTEN}`}>
      {name}
    </span>
  )
}

// WHICH ACCOUNT THE THREAD RUNS ON (lib/threadAccounts.ts): at the right of the Claude group's heading, left of its
// gear (maintainer 2027-01-01; a row under the models read as one more of them). It opens onto the accounts the
// operator's account helper holds, and says "Account" until one is picked, then that account's name. No gold ring:
// that is the model's, and this stays as quiet as the gear. Grayed while another agent is chosen, whose threads have
// no such choice. On a running thread it is text: a thread stays on the account it started on.
function AccountControl({ accounts, chosen, typography, menuZClass, onDone }: {
  accounts: ProfileGridAccounts
  /** A Claude model is what the thread would start on. */
  chosen: boolean
  typography: string
  menuZClass: string
  onDone: () => void
}) {
  const { list, picked, signedIn, onPick } = accounts
  const triggerRef = useRef<HTMLDivElement>(null)
  // The open list, with the trigger's size when it opened. Radix opens a submenu to its trigger's right, which here
  // is on top of the gear, so the list is offset back by the trigger's width and down past it: a list under its
  // trigger, as the gear's panel is under the gear. Where the screen's edge flips it, it ends at the trigger's right.
  // The gap between the two is the list's own margin, because Radix lets no offset part a list from its trigger.
  const [opened, setOpened] = useState<{ width: number; height: number }>()
  const onOpenChange = (next: boolean) => {
    const box = next ? triggerRef.current?.getBoundingClientRect() : undefined
    setOpened(box ? { width: box.width, height: box.height } : undefined)
  }
  if (!onPick) {
    return picked ? (
      <div data-profile-grid-account="" title="A thread stays on the account it started on" className="flex min-w-0 max-w-[18rem] items-baseline gap-2 text-muted-65">
        <span className="shrink-0">Account</span>
        <span className={`min-w-0 truncate text-muted ${AS_WRITTEN}`}>{picked.name}</span>
      </div>
    ) : null
  }
  const item = `relative flex w-full min-w-0 cursor-pointer select-none items-baseline gap-3 overflow-hidden rounded-md py-1 pl-2 pr-7 text-left text-muted outline-none data-[highlighted]:bg-panel-2 data-[highlighted]:text-fg data-[state=checked]:font-medium data-[state=checked]:text-fg ${typography}`
  const indicator = (
    <RadixMenu.ItemIndicator className="pointer-events-none absolute right-2 top-1/2 inline-flex -translate-y-1/2 items-center text-accent">
      <Check size={13} />
    </RadixMenu.ItemIndicator>
  )
  // A pick whose account the list no longer has is still what the thread would start on, so it is still listed.
  const gone = picked && !list.some((account) => account.id === picked.id) ? picked : undefined
  const pick = (next: typeof picked) => (event: Event) => {
    event.preventDefault()
    onPick(next)
    onDone()
  }
  return (
    <div data-profile-grid-account="" className="flex min-w-0 items-baseline">
      <RadixMenu.Sub open={opened !== undefined} onOpenChange={onOpenChange}>
        <RadixMenu.SubTrigger
          ref={triggerRef}
          aria-label={picked ? `Claude account, ${picked.name}` : "Claude account"}
          disabled={!chosen}
          title={chosen ? "The Claude account this thread starts on, and stays on" : "Choose a Claude model to pick its account"}
          className={`-my-0.5 flex min-w-0 max-w-[15rem] cursor-pointer select-none items-baseline gap-[3px] rounded-[5px] px-1.5 py-0.5 outline-none transition-colors data-[highlighted]:bg-panel-2 data-[state=open]:bg-panel-2 data-[highlighted]:text-fg data-[state=open]:text-fg data-[disabled]:cursor-not-allowed data-[disabled]:opacity-45 ${typography} ${picked ? "text-fg/90" : "text-muted-70"}`}
        >
          <span className={`min-w-0 truncate ${picked ? AS_WRITTEN : ""}`}>{picked?.name ?? "Account"}</span>
          <ChevronDown aria-hidden="true" size={12} style={onCapBand(12)} className="shrink-0 opacity-70" />
        </RadixMenu.SubTrigger>
        <RadixMenu.Portal>
          <RadixMenu.SubContent data-scroll-view="one" sideOffset={-(opened?.width ?? 0)} alignOffset={opened?.height ?? 0} collisionPadding={8} aria-label="Claude accounts" className={`profile-grid-submenu mt-1 ${menuZClass} ${OPAQUE_SURFACE_BASE} max-h-[min(320px,var(--radix-dropdown-menu-content-available-height))] min-w-[11rem] max-w-[min(22rem,calc(100vw-1rem))] overflow-y-auto rounded-lg p-1 ${typography}`}>
            <RadixMenu.RadioGroup value={picked?.id ?? ""}>
              <RadixMenu.RadioItem value="" title={signedIn ? `${signedIn} now, and whichever account is signed in later` : undefined} onSelect={pick(undefined)} className={item}>
                <span className={`min-w-0 truncate ${AS_WRITTEN}`}>{SIGNED_IN_ACCOUNT_LABEL}</span>
                {indicator}
              </RadixMenu.RadioItem>
              <RadixMenu.Separator className="mx-1 my-1 h-px bg-border" />
              {list.map((account) => {
                const word = accountWord(account, false)
                return (
                  <RadixMenu.RadioItem
                    key={account.id}
                    value={account.id}
                    textValue={account.label}
                    title={account.detail ? `${account.label}: ${account.detail}` : account.label}
                    onSelect={pick({ id: account.id, name: account.label })}
                    className={item}
                  >
                    <span className={`min-w-0 flex-1 truncate ${AS_WRITTEN}`}>{account.label}</span>
                    {word && <span className={`shrink-0 font-normal text-muted-65 ${AS_WRITTEN}`}>{word}</span>}
                    {indicator}
                  </RadixMenu.RadioItem>
                )
              })}
              {gone && (
                <RadixMenu.RadioItem value={gone.id} title={gone.name} onSelect={pick(gone)} className={item}>
                  <span className={`min-w-0 truncate ${AS_WRITTEN}`}>{gone.name}</span>
                  {indicator}
                </RadixMenu.RadioItem>
              )}
            </RadixMenu.RadioGroup>
          </RadixMenu.SubContent>
        </RadixMenu.Portal>
      </RadixMenu.Sub>
    </div>
  )
}

// An always-named agent this machine lacks (ProfileGridGroup.install): one muted cell under its grayed name,
// where its models would be, linking to its install page. One font, the menu's own: the command Frizz looks
// for on PATH is in the tooltip, not set beside the word in code type (maintainer 2026-12-08).
function InstallLinkRow({ label, install, typography }: {
  label: string
  install: NonNullable<ProfileGridGroup["install"]>
  typography: string
}) {
  const cell = `${PROFILE_GRID_CELL_CLASS} w-max gap-[3px]`
  return (
    <div className="py-0.5 pl-[1px]">
      {install.homepage ? (
        <RadixMenu.Item asChild className={`${cell} no-underline`}>
          <a data-profile-grid-install="" href={install.homepage} target="_blank" rel="noopener noreferrer" title={`Install ${label}. Frizz runs ${install.command} from PATH`}>
            Install
            <ArrowUpRight aria-hidden="true" size={12} className="shrink-0 translate-y-[0.5px] text-fg/55" />
          </a>
        </RadixMenu.Item>
      ) : (
        // An operator's own entry has no page to send anyone to.
        <div data-profile-grid-install="" className={`${cell} cursor-default`} title={`Frizz runs ${install.command} from PATH`}>Not on PATH</div>
      )}
    </div>
  )
}

// The menu's foot: the ACP agents Frizz supports that this machine lacks, folded under one quiet "Other
// agents" heading that opens in place, as a pane of the menu itself (maintainer 2026-12-08). Each links to its install page; the command Frizz looks for is
// in its tooltip. Folded by default, so the grid above never grows by rows the operator cannot pick.
function NotInstalledRow({ agents, typography }: {
  agents: readonly NotInstalledAgent[]
  typography: string
}) {
  const [open, setOpen] = useState(false)
  const item = `flex min-w-0 cursor-pointer select-none items-center gap-[3px] rounded-md px-1.5 py-1 text-left text-fg/90 no-underline outline-none data-[highlighted]:bg-panel-2 data-[highlighted]:text-fg ${typography}`
  return (
    <div data-profile-grid-not-installed="">
      <RadixMenu.Item
        aria-expanded={open}
        // Opening the pane keeps the menu open: it is part of the menu, not a choice.
        onSelect={(event) => {
          event.preventDefault()
          setOpen((was) => !was)
        }}
        className="flex w-max max-w-full cursor-pointer select-none items-baseline gap-[3px] rounded px-1.5 pb-1 pt-1 text-left font-medium tracking-[0.07em] text-muted-55 outline-none data-[highlighted]:text-fg"
      >
        {OTHER_AGENTS_LABEL}
        {/* On a baseline row the 12px box sits on the baseline, so its ink rode 2px above the petite caps' band
            (measured dark and light, dsf 4, 2026-12-08); lowered 2.5px it reads on the band. */}
        <ChevronDown aria-hidden="true" size={12} className={`shrink-0 translate-y-[2.5px] text-fg/55 transition-transform ${open ? "rotate-180" : ""}`} />
      </RadixMenu.Item>
      {open && (
        <RadixMenu.Group aria-label={`${OTHER_AGENTS_LABEL}, not installed`} className="grid grid-cols-2 gap-x-2">
          {agents.map((agent) => (
            <RadixMenu.Item key={agent.id} asChild className={item}>
              <a href={agent.homepage} target="_blank" rel="noopener noreferrer" title={`Install ${agent.label}. Frizz runs ${agent.command} from PATH`}>
                <span className="min-w-0 truncate">{agent.label}</span>
                <ArrowUpRight aria-hidden="true" size={12} className="shrink-0 translate-y-[0.5px] text-fg/55" />
              </a>
            </RadixMenu.Item>
          ))}
        </RadixMenu.Group>
      )}
    </div>
  )
}
