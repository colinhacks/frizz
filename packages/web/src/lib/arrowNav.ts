import { drawnUnderParent } from "@frizz/shared"
import { consoleThreadKey, openThread, showQuestionsInPane, store } from "../store.ts"
import { openInPlace } from "./router.ts"
import { keyProject, threadKey } from "./threadKey.ts"
import { paneKeyboardPeek } from "./threadPane.ts"

// THE ARROW KEYS WALK A DESKTOP BOARD AS THREE COLUMNS (maintainer 2026-12-13). Left to right:
//
//   PROJECTS — the project rail (ProjectRail.tsx), or the breadcrumb's project menu where no rail stands.
//   THREADS  — the pane's sidebar: its rows, with the new-thread prompt box above the first.
//   THREAD   — the pane's thread: its transcript, with its prompt box below it.
//
// ↑ and ↓ move within a column, → goes one column right and ← one column left. Each column and each row is
// marked in the markup (`data-arrow-column`, `data-arrow-nav`), so what is walked is what is drawn, in the
// order it is drawn. A band folded shut draws no rows, so its header is the stop instead, and → unfolds it.
//
// A ROW THE ARROWS LAND ON OPENS IN THE PANE, as j and k step it (lib/threadPane.ts stepPane), but without
// the caret: the pane is where a thread is read, so walking the sidebar reads each one. → is what puts the
// caret in the thread's prompt box. A PROJECT THE ARROWS LAND ON DOES NOT OPEN: a board is a whole page to
// load, so ↑ and ↓ only move the focus down the rail (its tooltip names the project) and → goes there.
//
// THE KEYS STAY WITH WHATEVER ALREADY OWNS THEM. A text box keeps its caret keys, a menu, a radio group or a
// diff its own, and a focused transcript scrolls with ↑ and ↓ as any scroller does. Only the keys that would
// do nothing there are taken: ↑ in an EMPTY prompt box climbs into the transcript, ← at index 0 of a thread's
// prompt box (a fresh press, never a held key) returns to the sidebar, ↓ at the transcript's bottom drops into
// the box, ↓ in an empty new-thread box drops onto the first row, and ← in the transcript goes back to the
// sidebar. Escape in a thread's prompt box lands on its row (Composer.tsx).
//
// DESKTOP ONLY: PaneLayout (ThreadPane.tsx) calls it, and a phone has no pane, no rail and, nearly always,
// no arrow keys.

export type ArrowColumn = "projects" | "threads" | "thread"

/** What the arrows take: the plain keys, with no modifier. */
export type ArrowKey = "ArrowUp" | "ArrowDown" | "ArrowLeft" | "ArrowRight" | "Enter"

/** What has the focus inside its column. */
export type ArrowFocus = "item" | "dispatch-box" | "prompt-box" | "transcript" | "field" | "other"

export type ArrowState = {
  key: ArrowKey
  /** The column holding the focus, or null with nothing focused (the page itself). */
  column: ArrowColumn | null
  on: ArrowFocus
  /** The focused box holds no text. */
  empty: boolean
  /** The caret in the focused box is at index 0 with no selection (its upper-left corner). */
  atStart: boolean
  /** The transcript is scrolled to its end. */
  atBottom: boolean
  /** The pane is full screen, its sidebar put away. */
  folded: boolean
  repeat: boolean
}

export type ArrowAction =
  | { kind: "none" }
  /** Up or down the column the focus is in (from the open row, with nothing focused). */
  | { kind: "step"; delta: 1 | -1 }
  /** Into the column on the right: a row's thread, a rail item's project. */
  | { kind: "open" }
  | { kind: "to-projects" }
  | { kind: "to-threads" }
  /** Into the shown thread: its prompt box, or its transcript where it has none. */
  | { kind: "into-thread" }
  | { kind: "to-transcript"; scroll: 0 | 1 | -1 }
  | { kind: "to-prompt-box" }

const NONE: ArrowAction = { kind: "none" }

/** What a key does, decided from where the focus is: the model above as one table, so a test can read it. */
export function arrowAction(s: ArrowState): ArrowAction {
  const vertical = s.key === "ArrowUp" || s.key === "ArrowDown"
  const delta = s.key === "ArrowDown" ? 1 : -1
  switch (s.column) {
    case null:
      // Nothing focused, the page at rest: the sidebar's open row stands in for the focus, and full screen,
      // where no sidebar shows, the transcript does.
      if (vertical) return s.folded ? { kind: "to-transcript", scroll: delta } : { kind: "step", delta }
      if (s.key === "ArrowLeft") return { kind: "to-threads" }
      if (s.key === "ArrowRight") return { kind: "into-thread" }
      return NONE
    case "projects":
      if (vertical) return { kind: "step", delta }
      // Enter as well as →, so a project reached by keyboard lands the focus in its sidebar either way.
      if ((s.key === "ArrowRight" || s.key === "Enter") && s.on === "item") return { kind: "open" }
      return NONE
    case "threads":
      if (s.on === "dispatch-box") return s.key === "ArrowDown" && s.empty ? { kind: "step", delta: 1 } : NONE
      if (s.on === "field") return NONE
      if (vertical) return { kind: "step", delta }
      if (s.key === "ArrowLeft") return { kind: "to-projects" }
      // Enter on a row is the link's own: it opens the thread with the caret in its box, as a click does.
      if (s.key === "ArrowRight" && s.on === "item") return { kind: "open" }
      return NONE
    case "thread":
      if (s.on === "prompt-box") {
        if (s.key === "ArrowUp" && s.empty) return { kind: "to-transcript", scroll: 0 }
        // A held ← back through a draft stops at index 0; a fresh press at the start returns to the sidebar.
        if (s.key === "ArrowLeft" && s.atStart && !s.repeat) return { kind: "to-threads" }
        return NONE
      }
      if (s.on === "field") return NONE
      if (s.key === "ArrowLeft") return { kind: "to-threads" }
      // A held ↓ reading to the end stops there; a fresh press goes on into the box.
      if (s.on === "transcript" && s.key === "ArrowDown" && s.atBottom && !s.repeat) return { kind: "to-prompt-box" }
      return NONE
  }
}

// ── the page ──────────────────────────────────────────────────────────────────────────────────────

const COLUMN = "data-arrow-column"
const ITEM = "data-arrow-nav"
/** A folded band's header (Sidebar.tsx SectionHeader): a stop the arrows land on, which → unfolds. */
const FOLD = "data-arrow-fold"
const TRANSCRIPT = "[data-drawer-transcript-scroll]"
const PROMPT_BOX = "[data-thread-chat-footer] textarea"

/** Keys a focused element answers itself, past the text boxes, menus and dialogs lib/shortcuts.ts names. */
const ARROW_OWNERS =
  "input, textarea, select, [contenteditable]:not([contenteditable='false']), [role='menu'], [role='menubar'], [role='listbox'], [role='dialog'], [role='alertdialog'], [role='radiogroup'], [role='radio'], [role='tablist'], [role='tab'], [role='slider'], [role='spinbutton'], [role='grid'], [role='tree'], [role='treegrid']"

function columnEl(column: ArrowColumn): HTMLElement | null {
  return document.querySelector<HTMLElement>(`[${COLUMN}="${column}"]`)
}

function columnOf(el: Element | null): ArrowColumn | null {
  const value = el?.closest(`[${COLUMN}]`)?.getAttribute(COLUMN)
  return value === "projects" || value === "threads" || value === "thread" ? value : null
}

/** A column's rows as drawn: on screen, and not behind full screen's closed sidebar (`inert`). */
function items(column: "projects" | "threads"): HTMLElement[] {
  return [...document.querySelectorAll<HTMLElement>(`[${ITEM}="${column}"]`)].filter(
    (el) => el.getClientRects().length > 0 && !el.closest("[inert]"),
  )
}

/** The row for what is on screen: the pane's thread or view, or the project the page shows. */
function currentItem(list: readonly HTMLElement[]): HTMLElement | undefined {
  return list.find((el) => el.hasAttribute("aria-current"))
}

function focusOnly(el: HTMLElement): void {
  el.focus({ preventScroll: true })
  el.scrollIntoView({ block: "nearest" })
}

function describe(active: Element | null, folded: boolean, key: ArrowKey, repeat: boolean): ArrowState {
  const column = active && active !== document.body ? columnOf(active) : null
  let on: ArrowFocus = "other"
  let empty = false
  let atStart = false
  let atBottom = false
  if (active instanceof HTMLElement && column) {
    if (active.hasAttribute(ITEM)) on = "item"
    else if (active instanceof HTMLTextAreaElement && column === "threads" && active === columnEl("threads")?.querySelector("textarea")) on = "dispatch-box"
    else if (active instanceof HTMLTextAreaElement && active.matches(PROMPT_BOX)) on = "prompt-box"
    else if (active.closest(ARROW_OWNERS)) on = "field"
    else if (active.closest(TRANSCRIPT)) on = "transcript"
    if (active instanceof HTMLTextAreaElement) {
      empty = active.value === ""
      atStart = active.selectionStart === 0 && active.selectionEnd === 0
    }
    const scroller = active.closest<HTMLElement>(TRANSCRIPT)
    if (scroller) atBottom = scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 2
  }
  return { key, column, on, empty, atStart, atBottom, folded, repeat }
}

function isFolded(): boolean {
  return document.querySelector("[data-pane-layout]")?.getAttribute("data-pane-layout") === "folded"
}

/** Is it one of the keys this takes, pressed bare? */
function arrowKey(event: KeyboardEvent): ArrowKey | null {
  if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey || event.isComposing) return null
  const key = event.key
  return key === "ArrowUp" || key === "ArrowDown" || key === "ArrowLeft" || key === "ArrowRight" || key === "Enter" ? key : null
}

/** PaneLayout's window handler hands every keystroke here first; true when this took it. */
export function onArrowNavKey(event: KeyboardEvent): boolean {
  const key = arrowKey(event)
  if (!key || event.defaultPrevented) return false
  const action = arrowAction(describe(document.activeElement, isFolded(), key, event.repeat))
  if (action.kind === "none") return false
  const took = run(action, event.repeat)
  if (took) event.preventDefault()
  return took
}

// A HELD ARROW MOVES THE FOCUS AND OPENS ONLY WHERE IT STOPS: each row's thread is a transcript to read and
// draw, and the ones a held key runs past are never looked at. The row is opened on the key's release.
let heldOn: HTMLElement | null = null

export function onArrowNavKeyUp(event: KeyboardEvent): void {
  if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return
  const row = heldOn
  heldOn = null
  if (row && document.activeElement === row) preview(row)
}

function run(action: ArrowAction, repeat: boolean): boolean {
  if (action.kind !== "to-threads") cancelLanding()
  switch (action.kind) {
    case "none":
      return false
    case "step":
      return step(action.delta, repeat)
    case "open":
      return open()
    case "to-projects":
      return toProjects()
    case "to-threads":
      return toThreads()
    case "into-thread":
      return intoThread()
    case "to-transcript":
      return toTranscript(action.scroll)
    case "to-prompt-box": {
      const box = promptBox()
      if (!box) return false
      box.focus({ preventScroll: true })
      return true
    }
  }
}

function step(delta: 1 | -1, repeat: boolean): boolean {
  const active = document.activeElement
  const column = columnOf(active) ?? "threads"
  if (column === "thread") return false
  const list = items(column)
  if (list.length === 0) return false
  // From the focused row, or the row nearest the focused control in the order they are drawn; with nothing
  // focused, from the open row.
  const from = active instanceof HTMLElement && active !== document.body ? active : currentItem(list)
  let target: HTMLElement | undefined
  if (!from) target = list[0]
  else if (list.includes(from)) target = list[list.indexOf(from) + delta]
  else if (delta === 1) target = list.find((el) => from.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING)
  else target = [...list].reverse().find((el) => from.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_PRECEDING)
  if (!target) {
    // ↑ from the first row is the new-thread box above it.
    if (column === "threads" && delta === -1 && from === list[0]) {
      const box = columnEl("threads")?.querySelector("textarea")
      if (box && !box.disabled) {
        box.focus()
        return true
      }
    }
    // At either end the key stays taken, so the page under the column does not scroll instead.
    return from !== undefined && list.includes(from)
  }
  focusOnly(target)
  if (column === "threads") {
    if (repeat) heldOn = target
    else preview(target)
  }
  return true
}

/** Show a row's thread, or its view, in the pane without moving the caret there. */
function preview(row: HTMLElement): void {
  heldOn = null
  // A folded band's header opens nothing until → unfolds it.
  if (row.hasAttribute(FOLD)) return
  const slug = row.closest("[data-sidebar-item]")?.getAttribute("data-sidebar-item")
  if (!slug) {
    // A view of its own (the questions row): switch through the store so rapid ↓ taps past it never let
    // an async router navigation to /questions arrive late and overwrite the thread the next tap opened.
    if (row.closest("[data-questions-row]")) {
      if (!store.paneQuestions || store.paneSlug !== null) showQuestionsInPane()
      return
    }
    if (!row.hasAttribute("aria-current")) row.click()
    return
  }
  const key = consoleThreadKey(slug)
  if (key === null || store.paneSlug === key) return
  // A thread with no session is a document, which opens in a sheet over the page rather than in the pane.
  if (store.board?.threads.find((t) => t.id === key)?.runtime === "none") return
  // WALKING THE ROWS IS BROWSING, NOT OPENING: each step takes over the history entry of the one before, so
  // Back leaves the walk in one step rather than retracing every row it passed.
  if (store.paneSlug !== null || store.paneQuestions) openInPlace(key)
  openThread(key)
}

function open(): boolean {
  const active = document.activeElement
  if (!(active instanceof HTMLElement)) return false
  if (columnOf(active) === "projects") {
    if (active.getAttribute("aria-current") === "page") return toThreads()
    landing = Date.now() + LANDING_MS
    active.click()
    return true
  }
  // A folded band unfolds, the focus staying on its header for ↓ to go on into the rows it showed.
  if (active.hasAttribute(FOLD)) {
    if (active.getAttribute("aria-expanded") === "false") active.click()
    return true
  }
  const slug = active.closest("[data-sidebar-item]")?.getAttribute("data-sidebar-item")
  const key = slug ? consoleThreadKey(slug) : null
  // The thread already in the pane (the walk opened it) takes the caret at once; any other row opens the way
  // its click opens it, caret and all.
  if (key !== null && store.paneSlug === key) return intoThread()
  active.click()
  return true
}

function promptBox(): HTMLTextAreaElement | null {
  const box = columnEl("thread")?.querySelector<HTMLTextAreaElement>(PROMPT_BOX)
  return box && !box.disabled ? box : null
}

function transcript(): HTMLElement | null {
  return columnEl("thread")?.querySelector<HTMLElement>(TRANSCRIPT) ?? null
}

function intoThread(): boolean {
  const target = promptBox() ?? transcript()
  if (!target) return false
  target.focus({ preventScroll: true })
  return true
}

function toTranscript(scroll: 0 | 1 | -1): boolean {
  const scroller = transcript()
  if (!scroller) return false
  scroller.focus({ preventScroll: true })
  // From the page at rest the press that focuses it scrolls it too, as a key on a focused transcript would.
  if (scroll !== 0) scroller.scrollBy({ top: scroll * 40 })
  return true
}

type RowRevealer = (slug: string) => boolean
let revealer: RowRevealer | null = null
let landingFrame = 0

/**
 * Registered by the mounted sidebar (`Sidebar.tsx` / `ConsoleSidebar.tsx`) so returning from a thread whose
 * band is folded, paged, or virtualized off-screen can unfold or scroll its row into the DOM before focus
 * lands on it. Returns true when it changed state or scrolled toward mounting the row.
 */
export function registerSidebarRevealer(fn: RowRevealer): () => void {
  revealer = fn
  return () => {
    if (revealer === fn) revealer = null
  }
}

function cancelLanding(): void {
  if (landingFrame) {
    cancelAnimationFrame(landingFrame)
    landingFrame = 0
  }
}

/** The sidebar row id representing `slug`: `slug` itself, or its parent when drawn under it as a child. */
function sidebarSlugFor(slug: string): string {
  const t = store.board?.threads.find((x) => x.id === slug)
  if (!t?.parentSlug || !drawnUnderParent(t)) return slug
  const project = keyProject(slug)
  return project ? threadKey(project, t.parentSlug) : t.parentSlug
}

/** The mounted sidebar item for what the pane shows right now (thread row or Questions row). */
function openSidebarRow(list: readonly HTMLElement[]): HTMLElement | undefined {
  const current = currentItem(list)
  if (current) return current
  const slug = store.paneSlug
  if (!slug) return undefined
  const target = sidebarSlugFor(slug)
  return list.find((el) => el.closest("[data-sidebar-item]")?.getAttribute("data-sidebar-item") === target)
}

/** Focus a row without navigating away when an open thread has no row in this sidebar view. */
function focusFallbackRow(list: readonly HTMLElement[]): boolean {
  const row = list.find((el) => el.closest("[data-sidebar-item]") !== null) ?? list[0]
  if (!row) return false
  focusOnly(row)
  return true
}

/**
 * Put the focus on the sidebar's open row, or its first where none is open. Full screen the sidebar slides in
 * over the thread first, as the pointer at the window's edge brings it (ThreadPane.tsx), and stays while it
 * holds the focus. False when there is no row to land on.
 */
export function toThreads(): boolean {
  const column = columnEl("threads")
  if (!column) return false
  cancelLanding()
  if (column.closest("[inert]")) {
    paneKeyboardPeek.open = true
    let frames = 30
    landingFrame = requestAnimationFrame(function land() {
      landingFrame = 0
      if (!column.closest("[inert]")) landOnRow()
      else if (--frames > 0) landingFrame = requestAnimationFrame(land)
    })
    return true
  }
  return landOnRow()
}

/**
 * Arrive in the sidebar: on the open row (unfolding or scrolling its band first when hidden), or on the first
 * row when nothing is open in the pane, which then opens as any row the arrows reach does. Leaving an open
 * thread never calls `preview` on a fallback row, so it can never navigate away to Questions or another thread.
 */
function landOnRow(): boolean {
  cancelLanding()
  const list = items("threads")
  const open = openSidebarRow(list)
  if (open) {
    focusOnly(open)
    return true
  }
  const slug = store.paneSlug
  if (slug) {
    const target = sidebarSlugFor(slug)
    if (revealer?.(target)) {
      let frames = 20
      landingFrame = requestAnimationFrame(function wait() {
        landingFrame = 0
        if (store.paneSlug !== slug) return
        const fresh = items("threads")
        const hit = openSidebarRow(fresh)
        if (hit) {
          focusOnly(hit)
          return
        }
        // A folded Done band mounts DoneBand on the first frame and scrolls its virtualizer on the next.
        if (--frames > 0) {
          revealer?.(target)
          landingFrame = requestAnimationFrame(wait)
          return
        }
        focusFallbackRow(fresh)
      })
      return true
    }
    return focusFallbackRow(list)
  }
  const row = list[0]
  if (!row) return false
  focusOnly(row)
  preview(row)
  return true
}

function toProjects(): boolean {
  const rail = columnEl("projects")
  if (rail && rail.getClientRects().length > 0) {
    const list = items("projects")
    const item = currentItem(list) ?? list[0]
    if (!item) return false
    focusOnly(item)
    return true
  }
  // No rail on this page (turned off, or too narrow for one): the project menu at the head of the sidebar is
  // the switcher instead, opened as ↓ on it opens it, so its own arrows take over.
  const crumb = columnEl("threads")?.querySelector<HTMLElement>("[data-project-crumb]")
  if (!crumb || crumb.closest("[inert]")) return false
  crumb.focus({ preventScroll: true })
  crumb.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }))
  return true
}

// → ON A PROJECT LANDS IN ITS SIDEBAR. The board it goes to has not drawn a row yet, so the page that
// does picks the landing up (landInThreads), for a few seconds and no longer: a board that takes longer has
// been left to the reader's own hand.
const LANDING_MS = 4000
let landing = 0

/** On a board's arrival: if a project was opened by keyboard, put the focus in its sidebar once rows are drawn. */
export function landInThreads(): () => void {
  if (Date.now() > landing) return () => {}
  let frame = requestAnimationFrame(function attempt() {
    const active = document.activeElement
    // Anything that took the focus meanwhile, past the rail item that was pressed, is the reader's to keep.
    if (active && active !== document.body && columnOf(active) !== "projects") {
      landing = 0
      return
    }
    if (items("threads").length > 0 && landOnRow()) {
      landing = 0
      return
    }
    if (Date.now() < landing) frame = requestAnimationFrame(attempt)
  })
  return () => cancelAnimationFrame(frame)
}

/** Is the focus on a sidebar row? j and k move it with the pane (followOpenRow). */
export function focusOnThreadRow(): boolean {
  const active = document.activeElement
  return active instanceof HTMLElement && active.getAttribute(ITEM) === "threads"
}

/** After j or k stepped the pane, move the focus from the row it left to the row it opened. */
export function followOpenRow(): void {
  let frames = 10
  requestAnimationFrame(function attempt() {
    if (!focusOnThreadRow()) return
    const row = currentItem(items("threads"))
    if (row && row.closest("[data-sidebar-item]")?.getAttribute("data-sidebar-item") === store.paneSlug) focusOnly(row)
    else if (--frames > 0) requestAnimationFrame(attempt)
  })
}

/** Escape in a thread's prompt box: back to its row in the sidebar. False where the box is not the pane's. */
export function leavePromptBox(box: HTMLElement): boolean {
  if (columnOf(box) !== "thread") return false
  return toThreads()
}
