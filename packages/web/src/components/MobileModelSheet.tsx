import * as RadixDialog from "@radix-ui/react-dialog"
import * as RadixTabs from "@radix-ui/react-tabs"
import { useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react"
import { Check, ChevronDown, Loader2, Search, X } from "lucide-react"
import {
  profileGridActiveKey,
  profileGridAllOptions,
  profileGridDisplayParts,
  profileGridEffortLabel,
  profileGridListedMoreOptions,
  profileGridListedOptions,
  profileGridResolveSelection,
  profileGridShownModel,
  profileGridSelectionKey,
  profileGridSelectionKnown,
  type ProfileGridGroup,
  type ProfileGridOption,
  type ProfileGridSelection,
} from "../lib/profileGrid.ts"
import { readRecentPicks, recordRecentPicks, RECENT_SHOWN } from "../lib/recentModelPicks.ts"
import { useKeyboardInset } from "../lib/keyboardInset.ts"
import type { ProfileGridUpgrade } from "./ProfileGridSelector.tsx"
import { PhoneBarHoldContext } from "./Composer.tsx"
import { ExperimentalChip } from "./ui/ExperimentalChip.tsx"
import { Z_POPOVER } from "../lib/layers.ts"
import { handleDialogEscape } from "../lib/selectOverlay.ts"

// THE PHONE'S MODEL AND EFFORT PICKER — a bottom sheet in place of the desktop's grid popover.
//
// The grid is a matrix: one row per model, one column per effort level, six columns wide once a
// provider offers its ceiling. At 390px it clipped its sixth column on every row that had one (section 0
// of the approved phone mockup, 2026-09-30). The sheet splits the two axes instead: a list of models,
// then ONE set of effort chips for the model the list has checked. Every model's efforts are still the
// model's own — the chips are rebuilt from the checked row, never shared.
//
// ITS SHAPE, top to bottom (restructured 2026-12-01, from a measured 390px session):
//
//   Recent    up to three earlier picks as one-tap chips (lib/recentModelPicks.ts).
//   Tabs      one segmented pill per provider group, in the order `groups` gives them.
//   Panel     the active provider's models, full width, in their own scroll area.
//   Footer    the effort chips, pinned OUTSIDE the scroll area.
//
// Until then it was one long scroll of every group, then the effort row. With OpenCode installed that
// was 80 flat rows (two of its providers list the same names, so "GPT-6 Luna" and "Grok 4.7" each read
// twice), a 4,293px scroll in a 697px window, and the effort row — the tap that commits — at the very
// bottom of it. Tabs keep a big provider from burying the others; the pinned footer keeps the commit a
// thumb's reach away whatever the list's length; and a large list gets a search field and its own
// section headers (`option.section`, the providerID the desktop dropdown groups by too).
//
// It WRITES WHAT THE GRID WRITES: one `{ provider, model, effort }` through the caller's
// `onValueChange`, the same callback the popover fires. The only difference is WHEN. Checking a model
// and then an effort would be two writes on the grid's rules, and on a live thread each write is a
// runtime handoff — so the sheet holds the checked pair locally and commits it ONCE, when it closes. An
// effort tap closes it, and so does a recent chip; so do the scrim and Escape. A close that changed
// nothing writes nothing. Switching TABS changes nothing either: it only shows another provider's list,
// and the footer keeps naming the model that is checked, wherever it is.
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

// Past this many models a provider's panel gets a search field. Claude Code and Codex list four or five,
// an ACP agent a handful; OpenCode lists every model of every provider it holds a key for (80 on the
// machine this was measured on), which is the list a search is for.
export const MOBILE_MODEL_SEARCH_THRESHOLD = 12

// How long after asking a group for its list a pending recent chip waits for the group to report
// `loading` before reading "not loading" as "settled". The callers flip `loading` on their next render,
// a frame or two after the ask; this only bounds the ask that is answered with nothing at all.
const RECENT_ASK_GRACE_MS = 150

/** Whether `option` matches a search: every word of the query, in its name, its section or its slug. */
export function mobileModelMatches(option: ProfileGridOption, query: string): boolean {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean)
  if (words.length === 0) return true
  const haystack = `${option.label} ${option.section ?? ""} ${option.model}`.toLowerCase()
  return words.every((word) => haystack.includes(word))
}

/** `options` in section order (first appearance), as the desktop dropdown groups them. */
function sectionsOf(options: readonly ProfileGridOption[]): { label: string; options: ProfileGridOption[] }[] {
  const sections: { label: string; options: ProfileGridOption[] }[] = []
  for (const option of options) {
    const label = option.section ?? ""
    const section = sections.find((entry) => entry.label === label) ?? sections[sections.push({ label, options: [] }) - 1]!
    section.options.push(option)
  }
  return sections
}

/** The option's section when another option in its group shares its name ("GPT-6 Luna" under two of
 *  OpenCode's providers), so a label that stands alone can still say which one it is. */
function ambiguousSection(group: ProfileGridGroup | undefined, option: ProfileGridOption | undefined): string | undefined {
  if (!group || !option?.section) return undefined
  // Among the LISTED options: the configured-model alias carries its target's name, and is not a second row.
  const listed = [...profileGridListedOptions(group), ...profileGridListedMoreOptions(group)]
  return listed.filter((candidate) => candidate.label === option.label).length > 1 ? option.section : undefined
}

/** The chip text of a recent pick: what the model chip reads for it ("Opus 5.5 · high", "OpenCode Step 5"),
 *  plus the section when the name alone is ambiguous (`ambiguousSection`): a chip that cannot say which
 *  "GPT-6 Luna" it is would be a coin toss.
 *
 *  Two flex items inside the chip's capped width, so a long name gives way and the effort never does:
 *  "OpenCode GPT-6 Luna (opencode-go) · medium" is ~300px of text in a 220px chip, and one truncating span
 *  cut it to "OpenCode GPT-6 Luna (ope…", hiding the very level the chip would commit. The effort keeps
 *  its leading space with `whitespace-pre` (a flex item drops leading white space otherwise), so the gap
 *  before the "·" is the one a short chip draws inline. */
function RecentLabel({ groups, pick }: { groups: readonly ProfileGridGroup[]; pick: ProfileGridSelection }) {
  const { name, edition, effort } = profileGridDisplayParts(groups, pick)
  const group = groups.find((candidate) => candidate.id === pick.provider)
  const option = group ? profileGridAllOptions(group).find((candidate) => candidate.model === pick.model) : undefined
  const section = ambiguousSection(group, option)
  return (
    <>
      {/* The ellipsis takes the truncating span's color, and with an edition or a section it is THEIR text
          that runs out, so the span is edition-toned and the name sets its own: an fg "…" after a muted
          "GPT-6 L" read as a different mark. */}
      <span className={`min-w-0 truncate ${edition || section ? "text-edition" : ""}`}>
        <span className="text-fg">{name}</span>
        {edition && <> {edition}</>}
        {section && <> ({section})</>}
      </span>
      {effort && <span data-mobile-model-recent-effort className="shrink-0 whitespace-pre">{` · ${effort}`}</span>}
    </>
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
  // The tab opens on the current value's provider, so the checked row is on screen; a value no group
  // owns (a provider since uninstalled) opens on the first group.
  const [tab, setTab] = useState<string>(() => groups.find((group) => group.id === value?.provider)?.id ?? groups[0]?.id ?? "")
  const activeGroup = groups.find((group) => group.id === tab) ?? groups[0]
  const [expandedMore, setExpandedMore] = useState<Record<string, boolean>>(() => {
    const initial: Record<string, boolean> = {}
    for (const group of groups) {
      if (value?.provider !== group.id) continue
      const shown = profileGridShownModel(group, value.model)
      if (profileGridListedMoreOptions(group).some((option) => option.model === shown)) initial[group.id] = true
    }
    return initial
  })
  // One query per tab: switching away and back keeps what was typed.
  const [queries, setQueries] = useState<Record<string, string>>({})
  // Read once per open: the strip is what this browser picked BEFORE this sheet, and a pick made in it
  // closes it anyway.
  const [recentStore] = useState(readRecentPicks)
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
      const next = profileGridResolveSelection(groups, { provider: selection.provider, model: selection.model, effort: selection.effort ?? "" })
      onValueChange(next)
      // The value being left goes in first, so the strip's first chip is the way back.
      const previous = value?.provider && value.model && profileGridSelectionKnown(groups, value)
        ? [{ provider: value.provider, model: value.model, effort: value.effort ?? "" }]
        : []
      recordRecentPicks(...previous, next)
    }
    onClose()
  }

  const draftGroup = groups.find((group) => group.id === draft.provider)
  const shownDraftModel = draftGroup ? profileGridShownModel(draftGroup, draft.model) : draft.model
  const checkedOption = draftGroup
    ? profileGridAllOptions(draftGroup).find((option) => option.model === shownDraftModel)
    : undefined

  // Request lazy option lists: immediately for grid groups (their lists are small and their tabs are a
  // tap away), and for a dropdown group (OpenCode, an ACP agent) once its tab is the one showing —
  // whether the sheet opened on it or the person switched to it. OpenCode starts its service to answer.
  useEffect(() => {
    for (const group of groups) if (group.layout !== "dropdown") group.onRequestOptions?.()
  }, [groups])
  useEffect(() => {
    activeGroup?.onRequestOptions?.()
  }, [activeGroup])

  // THE RECENT STRIP. Shown recents: not the current value, distinct by the row they would check (an
  // alias and its target are one pick), and known here — or about to be. A pick whose provider is not
  // installed (absent from `groups`) is skipped, not shown dead. But a provider whose list loads on demand
  // (OpenCode, an ACP agent, Antigravity) knows none of its models until it is asked, and a sheet opened
  // on Claude Code never asks OpenCode: its picks were filtered out as unknown, and "back to the OpenCode
  // model" — the strip's whole job — had no chip. So a pick whose group CAN list it is held PENDING while
  // that group is asked: drawn in its place as a quiet chip, filled in when the list arrives, and dropped
  // only once the list has settled without it (the model is gone, or the list failed).
  //
  // Settled is the group not loading once a short grace has passed since the ask. Not loading alone
  // cannot say it: right after the ask the caller has not re-rendered yet, and an ask the caller answers
  // from a cache, or ignores after a failure, never shows `loading` at all.
  const [askSettled, setAskSettled] = useState<ReadonlySet<string>>(() => new Set())
  const recents = useMemo(() => {
    const current = profileGridActiveKey(groups, value)
    const seen = new Set<string>()
    const picks: { pick: ProfileGridSelection; pending: boolean }[] = []
    for (const pick of recentStore) {
      const group = groups.find((candidate) => candidate.id === pick.provider)
      if (!group) continue
      let key: string | undefined
      let pending = false
      if (profileGridSelectionKnown(groups, pick)) key = profileGridActiveKey(groups, pick)
      else if (group.onRequestOptions && (group.loading || !askSettled.has(group.id))) {
        // Not comparable to the others until its list names its row; the stored pick stands in.
        key = `pending:${profileGridSelectionKey(pick)}`
        pending = true
      }
      if (!key || key === current || seen.has(key)) continue
      seen.add(key)
      picks.push({ pick, pending })
      if (picks.length === RECENT_SHOWN) break
    }
    return picks
  }, [groups, recentStore, value, askSettled])

  // Ask each group a pending chip waits on, once per open — only those: a provider nobody picked from is
  // never started for the strip. Whether the sheet opened on it or not, the ask is the same call its tab
  // makes, and the callers make it idempotent.
  const askedRef = useRef(new Set<string>())
  const graceTimersRef = useRef<number[]>([])
  useEffect(() => () => graceTimersRef.current.forEach((timer) => clearTimeout(timer)), [])
  const waitingOn = [...new Set(recents.filter((recent) => recent.pending).map((recent) => recent.pick.provider))].join("\n")
  useEffect(() => {
    for (const id of waitingOn ? waitingOn.split("\n") : []) {
      if (askedRef.current.has(id)) continue
      askedRef.current.add(id)
      groups.find((group) => group.id === id)?.onRequestOptions?.()
      graceTimersRef.current.push(window.setTimeout(() => setAskSettled((previous) => new Set(previous).add(id)), RECENT_ASK_GRACE_MS))
    }
    // `groups` is read for the ask itself, not as a trigger: it changes identity on every list update.
  }, [waitingOn])

  // THE KEYBOARD. The sheet is fixed to the layout viewport's bottom, which a phone keyboard covers
  // without moving (lib/keyboardInset.ts). While the search field has focus, the sheet grows a spacer of
  // the covered height under its content and caps itself to the visible band, so the field and the rows
  // under it stay above the keyboard; the recent strip and the effort footer step aside for the list
  // meanwhile, because ~400px of visible band cannot hold all of it and a search is about finding a row.
  // Measured only while typing: the sheet's own slide-up moves its bottom edge, which the measurement
  // would otherwise read as a keyboard.
  const contentRef = useRef<HTMLDivElement | null>(null)
  // The content element as STATE too: Radix's portal mounts it a commit after this component, so an
  // effect keyed on nothing would run once against a null ref and never again.
  const [contentEl, setContentEl] = useState<HTMLDivElement | null>(null)
  const setContent = useCallback((el: HTMLDivElement | null) => {
    contentRef.current = el
    setContentEl(el)
  }, [])
  const [typing, setTyping] = useState(false)
  const keyboard = useKeyboardInset(contentRef, typing)
  const typingUp = keyboard > 0

  // THE SHEET NEVER SHRINKS WHILE OPEN. Its height follows the active tab's list, and a bottom sheet that
  // shrinks moves its top: the tabs would jump down under the finger on every switch to a shorter list
  // (Claude Code's four rows after OpenCode's eighty). So its height ratchets up to the tallest it has
  // been, capped at its max, and the slack sits inside the list area, above the footer.
  const [floor, setFloor] = useState(0)
  const typingRef = useRef(false)
  typingRef.current = typingUp
  useLayoutEffect(() => {
    const el = contentEl
    if (!el || typeof ResizeObserver === "undefined") return
    const observer = new ResizeObserver(() => {
      if (typingRef.current) return
      setFloor((previous) => Math.max(previous, el.offsetHeight))
    })
    observer.observe(el)
    return () => observer.disconnect()
  }, [contentEl])
  const visualHeight = typeof window !== "undefined" ? window.visualViewport?.height : undefined
  const sizeStyle = typingUp && visualHeight
    // The visible band, less a 12px reveal of the page above, plus the strip the keyboard hides.
    ? { maxHeight: `${Math.round(visualHeight - 12 + keyboard)}px` }
    : floor > 0 ? { minHeight: `min(${floor}px, 86%)` } : undefined

  // Keep the active tab in view in a track that scrolls sideways (five providers at 375px).
  const tabTrackRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const track = tabTrackRef.current
    const active = track?.querySelector<HTMLElement>(`[data-mobile-model-tab][data-state="active"]`)
    if (!track || !active) return
    const left = active.offsetLeft - 18
    const right = active.offsetLeft + active.offsetWidth + 18 - track.clientWidth
    if (track.scrollLeft > left) track.scrollLeft = left
    else if (track.scrollLeft < right) track.scrollLeft = right
  }, [tab, contentEl])

  const panelScrollRef = useRef<HTMLDivElement>(null)
  // Bring the checked row into view each time its tab is shown — OpenCode's configured model can sit sixty
  // rows down, and a tab's list is mounted afresh at the top whenever the tab is picked. Re-run as a lazy
  // list arrives, so a row that loads late is found, but only once per showing, so it never pulls back a
  // list somebody has since scrolled.
  const revealedRef = useRef(new Set<string>())
  const shownTabRef = useRef<string | undefined>(undefined)
  const activeCount = activeGroup ? profileGridAllOptions(activeGroup).length : 0
  useEffect(() => {
    if (activeGroup && shownTabRef.current !== activeGroup.id) {
      shownTabRef.current = activeGroup.id
      revealedRef.current.delete(activeGroup.id)
    }
    // Not while the list is still loading: the saved model's stand-in row sits at the top until the list
    // arrives and moves it, and revealing the stand-in would spend the one reveal on the wrong place.
    if (!activeGroup || activeGroup.loading || revealedRef.current.has(activeGroup.id)) return
    const scroller = panelScrollRef.current
    const row = scroller?.querySelector<HTMLElement>(`[data-mobile-model-row][aria-checked="true"]`)
    if (!scroller || !row) return
    revealedRef.current.add(activeGroup.id)
    // From the two boxes, not offsetTop: the row's offset parent is the sheet, not the list.
    const box = scroller.getBoundingClientRect()
    const rowBox = row.getBoundingClientRect()
    if (rowBox.bottom > box.bottom) scroller.scrollTop += rowBox.top - box.top - (box.height - rowBox.height) / 2
  }, [activeGroup, activeCount, contentEl])

  const pick = (group: ProfileGridGroup, option: ProfileGridOption) =>
    setDraft({ provider: group.id, model: option.model, effort: effortFor(option, draft.effort) })

  const row = (group: ProfileGridGroup, option: ProfileGridOption, dim = false) => {
    // OpenCode's and Antigravity's configured model is checked on its own model's row.
    const checked = draft.provider === group.id && profileGridShownModel(group, draft.model) === option.model
    return (
      <button
        key={option.model}
        type="button"
        role="radio"
        aria-checked={checked}
        data-mobile-model-row={option.model}
        // A tap on a search match while the keyboard is up: the press must not take focus from the field,
        // or its blur ends `typing` on mousedown, and the title, the strip, the note and the footer
        // re-mount and the height cap lifts BEFORE the click resolves. The rows move under the finger, the
        // release lands on another element, and the tap is lost. So the field keeps focus through the
        // press, and the click puts the keyboard away after it has checked the row: the sheet folds back
        // with the footer, where the effort for that row is the next tap. (The Clear button holds focus
        // the same way.)
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => {
          pick(group, option)
          const focused = document.activeElement
          if (focused instanceof HTMLElement && focused.matches("[data-mobile-model-search]")) focused.blur()
        }}
        className="flex min-h-[48px] w-full items-center gap-3 px-[18px] text-left active:bg-hover"
      >
        <span className={`min-w-0 flex-1 truncate ${dim ? "text-[15px] text-fg/90" : "text-[15.5px] text-fg"}`}>
          <ModelName option={option} />
        </span>
        {checked && <Check aria-hidden size={18} strokeWidth={2.6} className="shrink-0 text-fg" />}
      </button>
    )
  }

  const panel = (group: ProfileGridGroup) => {
    const listed = profileGridListedOptions(group)
    const listedMore = profileGridListedMoreOptions(group)
    const moreOpen = Boolean(expandedMore[group.id])
    const searchable = listed.length + listedMore.length > MOBILE_MODEL_SEARCH_THRESHOLD
    const query = searchable ? queries[group.id] ?? "" : ""
    const matching = listed.filter((option) => mobileModelMatches(option, query))
    // Headers only sort a list of SEVERAL providers, as on the desktop: with one they would repeat the tab.
    // Decided on the whole list, so a search that narrows to one provider keeps its header.
    const headed = sectionsOf(listed).filter((section) => section.label).length > 1
    // The note steps aside while the keyboard is up, with the title, the strip and the footer: at 375x667
    // the band above a keyboard holds two and a half rows once all of them are drawn.
    const note = (group.signedOut || group.experimental) && !typingUp
    return (
      <>
        {(note || searchable) && (
          <div className="shrink-0 px-[18px] pb-2 pt-2.5">
            {/* What the desktop menu writes beside the provider's name. On a model row it read as that
                model's property, so it heads the panel instead. */}
            {note && (
              <div data-mobile-model-panel-note className="flex min-h-[22px] items-center gap-2 text-[13px] text-muted">
                {group.signedOut && <span data-mobile-model-signed-out>Not signed in</span>}
                {group.experimental && <ExperimentalChip className="shrink-0" />}
              </div>
            )}
            {searchable && (
              // Return closes the keyboard: the matches are already listed under the field. A one-line
              // field's Return submits its form, so the form's submit is what blurs it, and no key handler
              // reads Enter for itself (lib/enterKey.guard.test.ts).
              <form
                role="search"
                onSubmit={(event) => {
                  event.preventDefault()
                  event.currentTarget.querySelector("input")?.blur()
                }}
              >
              <label className={`flex h-[40px] items-center gap-1.5 rounded-[12px] border border-border-strong bg-bg px-3 focus-within:border-fg/40 ${note ? "mt-2" : ""}`}>
                <Search aria-hidden size={16} className="shrink-0 text-muted" />
                <input
                  type="search"
                  data-mobile-model-search={group.id}
                  value={query}
                  onChange={(event) => {
                    setQueries((previous) => ({ ...previous, [group.id]: event.target.value }))
                    // A new query is a new list: start it at its top, or a scroll kept from the long list
                    // leaves the short one scrolled past its first section under a stuck header.
                    if (panelScrollRef.current) panelScrollRef.current.scrollTop = 0
                  }}
                  onFocus={() => setTyping(true)}
                  onBlur={() => setTyping(false)}
                  enterKeyHint="search"
                  autoComplete="off"
                  autoCorrect="off"
                  autoCapitalize="off"
                  spellCheck={false}
                  aria-label={`Search ${group.label} models`}
                  placeholder={`Search ${listed.length} models`}
                  // 16px: iOS zooms the page into any field set smaller.
                  className="min-w-0 flex-1 bg-transparent text-[16px] leading-[22px] text-fg outline-none placeholder:text-muted [&::-webkit-search-cancel-button]:hidden"
                />
                {query && (
                  <button
                    type="button"
                    aria-label="Clear search"
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => {
                      setQueries((previous) => ({ ...previous, [group.id]: "" }))
                      if (panelScrollRef.current) panelScrollRef.current.scrollTop = 0
                    }}
                    className="-mr-1.5 flex h-[28px] w-[28px] shrink-0 items-center justify-center rounded-full text-muted active:bg-hover"
                  >
                    <X aria-hidden size={16} />
                  </button>
                )}
              </label>
              </form>
            )}
          </div>
        )}
        <div key={group.id} ref={panelScrollRef} data-mobile-model-list className="min-h-0 flex-1 overflow-y-auto overscroll-contain scrollbar-none">
          <div role="radiogroup" aria-label={group.label}>
            {headed
              ? sectionsOf(matching).map((section, index) => (
                  <div key={section.label || `s${index}`} role="group" aria-label={section.label || undefined}>
                    {section.label && (
                      // Sticky inside the list, so a row far down a long provider still says whose it is.
                      <div data-mobile-model-section={section.label} className="sticky top-0 z-[1] flex h-[30px] items-center bg-panel px-[18px] text-[12.5px] font-medium text-muted">
                        {section.label}
                      </div>
                    )}
                    {section.options.map((option) => row(group, option))}
                  </div>
                ))
              : matching.map((option) => row(group, option))}
          </div>
          {query && matching.length === 0 && (
            <div className="px-[18px] py-3 text-[14px] text-muted">No models match “{query.trim()}”</div>
          )}
          {listedMore.length > 0 && !query && (
            <>
              {/* The chevron is the label's handle, so it sits close: lucide's 16px chevron paints 8px of
                  its box, so a 2px gap draws 6.6px of ink from "models" (gap-2 drew 12.6px, and the chevron
                  read as a separate control). Measured in sans at 14px, 2026-12-01. */}
              <button
                type="button"
                aria-expanded={moreOpen}
                data-mobile-model-more={group.id}
                onClick={() => setExpandedMore((prev) => ({ ...prev, [group.id]: !prev[group.id] }))}
                className="flex min-h-[44px] w-full items-center gap-0.5 px-[18px] text-left active:bg-hover"
              >
                <span className="min-w-0 truncate text-[14px] text-muted">{group.moreLabel ?? "Other models"}</span>
                <ChevronDown aria-hidden size={16} className={`shrink-0 text-muted transition-transform ${moreOpen ? "rotate-180" : ""}`} />
              </button>
              {moreOpen && (
                <div role="radiogroup" aria-label={group.moreLabel ?? "Other models"}>
                  {listedMore.map((option) => row(group, option, true))}
                </div>
              )}
            </>
          )}
          {(group.loading || group.notice) && (
            <div className="flex items-center gap-2 px-[18px] py-3 text-[13px] text-muted">
              {group.loading && <Loader2 aria-hidden size={13} className="shrink-0 animate-spin" />}
              {group.loading ? "Loading models…" : group.notice}
            </div>
          )}
          {!group.loading && !group.notice && listed.length + listedMore.length === 0 && (
            <div className="px-[18px] py-3 text-[14px] text-muted">No models available</div>
          )}
        </div>
      </>
    )
  }

  // EFFORT CHIPS, ALL OF THEM, NEVER CLIPPED. Claude Code's six levels at 14px measure ~410px of chip,
  // and the sheet has 339px at 375 wide; the row used to scroll sideways and cut Ultracode in half as
  // its cue. Now the chips sit on an equal-width grid that wraps: up to four levels in one row, five or
  // six as rows of three, seven or more as rows of four — so a row is never a lone chip, and every chip
  // is wider than its longest label ("Ultracode", 66px) at 375px.
  const efforts = checkedOption?.efforts ?? []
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
          data-mobile-model-sheet-scrim
          className={`fixed inset-0 ${Z_POPOVER} bg-scrim-50 transition-opacity duration-200 ${shown ? "opacity-100" : "opacity-0"}`}
        />
        <RadixDialog.Content
          ref={setContent}
          data-mobile-model-sheet
          aria-describedby={undefined}
          // Escape closes this sheet and not the new-thread page or drawer it opened from.
          onEscapeKeyDown={handleDialogEscape}
          // Focus nothing on open (a focused row would draw a ring the tap did not ask for, and a focused
          // search field would raise the keyboard), and give it back to nobody on close: returning it to
          // the prompt would raise the keyboard again.
          onOpenAutoFocus={(event) => event.preventDefault()}
          onCloseAutoFocus={(event) => event.preventDefault()}
          style={sizeStyle}
          className={`fixed inset-x-0 bottom-0 ${Z_POPOVER} flex max-h-[86%] flex-col overflow-hidden rounded-t-[16px] border-t border-border-strong bg-panel shadow-[0_-20px_60px_-10px_var(--sheet-shadow)] outline-none transition-transform duration-200 ease-out motion-reduce:transition-none ${
            typingUp ? "" : "pb-[calc(10px+env(safe-area-inset-bottom))]"
          } ${shown ? "translate-y-0" : "translate-y-full"}`}
        >
          <div className="mx-auto mt-[10px] h-[4px] w-[36px] shrink-0 rounded-full bg-muted/35" />
          <RadixDialog.Title className={typingUp ? "sr-only" : "shrink-0 px-[18px] pb-2 pt-3 text-[16px] font-semibold text-fg"}>Model</RadixDialog.Title>
          {recents.length > 0 && !typingUp && (
            <div data-mobile-model-recent className="flex shrink-0 items-center gap-1.5 overflow-x-auto px-[18px] pb-3 scrollbar-none">
              <span className="mr-1 shrink-0 text-[13px] text-muted">Recent</span>
              {recents.map(({ pick: recent, pending }) => pending ? (
                // Waiting on its provider's list: the provider's name and a spinner, in the chip's own
                // box, so the strip is drawn at its height from the first frame and the tabs under it
                // never move when the list arrives. It fills in, keeping its key, or leaves if the list
                // settles without it.
                <button
                  key={profileGridSelectionKey(recent)}
                  type="button"
                  disabled
                  aria-busy
                  data-pending=""
                  data-mobile-model-recent-pick={profileGridSelectionKey(recent)}
                  className="relative inline-flex h-[32px] shrink-0 items-center gap-[5px] rounded-full border border-border-strong px-[11px] text-[13.5px] text-muted"
                >
                  <span className="truncate">{groups.find((group) => group.id === recent.provider)?.label}</span>
                  <Loader2 aria-hidden size={13} className="shrink-0 animate-spin" />
                </button>
              ) : (
                <button
                  key={profileGridSelectionKey(recent)}
                  type="button"
                  data-mobile-model-recent-pick={profileGridSelectionKey(recent)}
                  // A recent pick is a whole choice — provider, model and effort — so it commits and closes.
                  onClick={() => close(recent)}
                  // 32px of chip, 44px of target, as the model chip in the prompt box.
                  className="relative inline-flex h-[32px] max-w-[220px] shrink-0 items-center rounded-full border border-border-strong px-[11px] text-[13.5px] text-fg after:absolute after:inset-x-0 after:-inset-y-[6px] after:content-[''] active:bg-hover"
                >
                  <RecentLabel groups={groups} pick={recent} />
                </button>
              ))}
            </div>
          )}
          <RadixTabs.Root
            value={activeGroup?.id ?? ""}
            onValueChange={setTab}
            className="flex min-h-0 flex-1 flex-col"
          >
            {/* One group (a running thread's picker holds only its own backend) needs no tabs. */}
            {groups.length > 1 && (
              <div ref={tabTrackRef} className={`shrink-0 overflow-x-auto px-[18px] pb-2.5 scrollbar-none ${typingUp ? "pt-3" : ""}`}>
                <RadixTabs.List aria-label="Provider" className="flex w-full min-w-max rounded-full border border-border bg-panel-2 p-[3px]">
                  {groups.map((group) => (
                    <RadixTabs.Trigger
                      key={group.id}
                      value={group.id}
                      data-mobile-model-tab={group.id}
                      // The provider of the CHECKED model, when it is not the tab on show: the footer's
                      // effort belongs to it, and this says where to find its row.
                      data-checked-provider={draft.provider === group.id ? "" : undefined}
                      className="relative h-[32px] flex-auto shrink-0 whitespace-nowrap rounded-full px-[9px] text-[13px] font-medium text-muted outline-none transition-colors focus-visible:ring-2 focus-visible:ring-fg/40 data-[state=active]:bg-elevated data-[state=active]:text-fg data-[state=active]:shadow-sm data-[state=active]:shadow-shadow-ink/20"
                    >
                      {group.label}
                    </RadixTabs.Trigger>
                  ))}
                </RadixTabs.List>
              </div>
            )}
            {activeGroup && (
              // Keyed by the provider: one Content takes each tab's value in turn, so without the key the
              // list scroller under it stayed mounted and a tab opened as far down as the last was left.
              // The checked row is still brought into view each time its tab is shown (the reveal above).
              <RadixTabs.Content
                key={activeGroup.id}
                value={activeGroup.id}
                data-mobile-model-panel={activeGroup.id}
                className="flex min-h-0 flex-1 flex-col border-t border-border outline-none"
              >
                {panel(activeGroup)}
              </RadixTabs.Content>
            )}
          </RadixTabs.Root>
          {!typingUp && (
            <div data-mobile-model-footer className="shrink-0 border-t border-border px-[18px] pt-3">
              {upgrade && (
                <div data-mobile-model-upgrade className="mb-3 flex items-center gap-3 border-b border-border pb-3">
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
              <div className="flex items-baseline gap-2 pb-2">
                <span className="shrink-0 text-[14px] font-semibold text-fg">Effort</span>
                {/* Which model the chips are for: the checked one may sit on another tab. */}
                {checkedOption && (
                  <span data-mobile-effort-model className="min-w-0 truncate text-[13px] text-muted">
                    {draftGroup && groups.length > 1 ? `${draftGroup.label} · ` : ""}{checkedOption.label}
                    {ambiguousSection(draftGroup, checkedOption) && ` (${ambiguousSection(draftGroup, checkedOption)})`}
                  </span>
                )}
              </div>
              {checkedOption && efforts.some(Boolean) ? (
                <div
                  role="radiogroup"
                  aria-label="Effort"
                  data-mobile-effort-grid
                  className="grid gap-x-1.5 gap-y-2 pb-1"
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
                        className={`relative inline-flex h-[36px] min-w-0 items-center justify-center rounded-full border px-2 text-[14px] after:absolute after:inset-x-0 after:-inset-y-[4px] after:content-[''] ${
                          on ? "border-fg bg-fg font-semibold text-bg" : "border-border-strong text-muted active:bg-hover"
                        }`}
                      >
                        <span className="truncate">{profileGridEffortLabel(effort)}</span>
                      </button>
                    )
                  })}
                </div>
              ) : (
                <div data-mobile-effort-empty className="pb-1 text-[14px] text-muted">
                  {checkedOption ? "Set by the agent" : "Choose a model first"}
                </div>
              )}
            </div>
          )}
          {/* The strip the keyboard covers: the content above it rises into the visible band. */}
          {typingUp && <div aria-hidden className="shrink-0" style={{ height: keyboard }} />}
        </RadixDialog.Content>
      </RadixDialog.Portal>
    </RadixDialog.Root>
  )
}

/**
 * The phone's model chip ("Opus 5.5 · high ⌄") and the sheet behind it. Takes the grid selector's own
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
