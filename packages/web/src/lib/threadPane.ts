import { createContext, useContext, useSyncExternalStore } from "react"
import { flushSync } from "react-dom"
import { proxy } from "valtio"
import { closeDrawersById, openThread, paneEnabled, showInPane, store } from "../store.ts"
import { nextAfterDone } from "../groups.ts"
import { SPLIT_QUERY, WIDE_MIN_PX, WIDE_QUERY } from "./breakpoints.ts"
import { prefersReducedMotion } from "./sheet.ts"
import { createListeners } from "./listeners.ts"

/**
 * True inside `PaneLayout`'s sidebar slot: the sidebar stays a full-height, internally scrolling column at
 * every desktop width instead of switching to the stacked board's `max-columns:` page-flow rules (`< 800px`),
 * which let the sidebar grow past `h-dvh` and let `scrollIntoView` scroll the whole pane off-screen.
 */
export const PaneSidebarContext = createContext(false)

export function useInPaneSidebar(): boolean {
  return useContext(PaneSidebarContext)
}

// THE ONE-THREAD PANE (maintainer 2026-11-06; tried on its own branch and landed 2026-11-09). The board's right-hand column shows
// one thread at full height, picked by a sidebar row. Done and Snooze bring up the next thread in the
// queue. With nothing picked the column offers the first item. A send stays on the thread; ⇧⌘⏎ sends
// and moves on.

// WHAT THE PANE SHOWS BESIDE ITS THREAD IS IN THE ADDRESS (maintainer 2026-11-11). lib/router.ts
// writes both and reads them back, so a reload, Back, a copied link and a second tab all open the thread
// the way it was being read:
//   · the sidebar put away is the thread's own path, `…/thread/<slug>`, its full-screen page since
//     2026-11-07, so every link to that page opens this view; beside the sidebar it is `?thread=<slug>`.
//   · the artifact rail is `artifacts=shown` or `artifacts=hidden` when the reader chose against what the
//     layout does by itself, and absent otherwise (paneRailWanted).
// Both were remembered in localStorage until then (`frizz.threadPanePrototype.v1`), which is gone: the URL
// is what is remembered now, and in the page the choice rides along from one thread to the next.

/** The artifact rail: what the window does by itself, or what the reader chose. */
export type PaneArtifacts = "default" | "shown" | "hidden"

/** How the pane lays its thread out: everything its address records beside the thread itself. */
export interface PaneColumns {
  /** The sidebar put away, which is full screen. */
  folded: boolean
  artifacts: PaneArtifacts
}

export const paneProto = proxy<PaneColumns>({ folded: false, artifacts: "default" })

/** Full screen, the sidebar slid in by the keyboard (lib/arrowNav.ts), until the focus leaves it. */
export const paneKeyboardPeek = proxy({ open: false })

/** The query parameter that says the reader chose to show or hide the artifact rail. */
export const ARTIFACTS_PARAM = "artifacts"

/** The rail choice a URL's query records. */
export function artifactsParam(search: string): PaneArtifacts {
  const value = new URLSearchParams(search).get(ARTIFACTS_PARAM)
  return value === "shown" || value === "hidden" ? value : "default"
}

// BESIDE THE SIDEBAR THE RAIL STANDS BY ITSELF ONLY WHERE IT FITS THERE (maintainer 2026-11-11). That is the three columns' width, WIDE_MIN_PX (lib/breakpoints.ts); narrower, it stands only when
// asked for. FULL SCREEN IT STANDS AT EVERY WIDTH (maintainer 2026-11-30), from the split width up, where it has room (SidePane and ChatView's
// `railBeside` draw nothing narrower); and entering full screen drops any earlier choice to hide it
// (setPaneFolded).
function railByDefault(wide: boolean, folded: boolean): boolean {
  return wide || folded
}

/** Does the reader want the rail, on a window that is (or is not) wide enough for the three columns, full
 *  screen or beside the sidebar? */
export function paneRailWanted(artifacts: PaneArtifacts, wide: boolean, folded: boolean): boolean {
  return artifacts === "shown" || (artifacts === "default" && railByDefault(wide, folded))
}

// The queue in the order the pane walks it, published by the mounted pane (usePaneQueue), so a click
// handler anywhere can ask for the next one without re-deriving the order, and which of its rows are pinned.
let queueIds: readonly string[] = []
let pinnedIds: ReadonlySet<string> = new Set()
export function publishPaneQueue(ids: readonly string[], pinned: readonly string[] = []): void {
  queueIds = ids
  pinnedIds = new Set(pinned)
}

// A thread just dismissed stays on the board for a moment after the human moved on, and the next
// dismissal must not walk back onto it. The same window the queue gave a dismissed card, before the pane.
const LEFT_MS = 8000
const left = new Map<string, number>()
function liveQueue(): string[] {
  const now = Date.now()
  for (const [slug, at] of left) if (now - at > LEFT_MS) left.delete(slug)
  return queueIds.filter((id) => !left.has(id))
}

/** The thread after `slug` (groups `nextAfterDone`); null when nothing else is waiting. Stepping row by row
 *  (`stepPane`) still reaches a pin. */
export function nextQueuedAfter(slug: string): string | null {
  return nextAfterDone(liveQueue(), (id) => id === slug, pinnedIds.has(slug), (id) => pinnedIds.has(id)) ?? null
}

// Set by the chord that moves on with a keyboard, by a click that opens a thread, and by a Done or Snooze that
// brings up the next one, so the caret lands in the next prompt box. Not by j/k: those step the queue from
// outside a text field, and a caret in the box would take the next j as a letter.
let focusNextComposer = false
export function takeComposerFocus(): boolean {
  const taken = focusNextComposer
  focusNextComposer = false
  return taken
}
/** The next thread the pane mounts takes the caret, for one opened by an address (lib/threadElsewhere.ts). */
export function focusComposerNext(): void {
  focusNextComposer = true
}

/**
 * Put the caret in the pane's prompt box: on the next frame, or on a later one while the thread's column is
 * still coming in. Gives up after two seconds, and as soon as anything else takes the focus (a card that focuses
 * its own button, the sidebar's rename box), which is then the reader's to keep.
 */
export function focusPaneComposer(): () => void {
  const from = document.activeElement
  let frames = 120
  let frame = requestAnimationFrame(function attempt() {
    const now = document.activeElement
    if (now && now !== from && now !== document.body) return
    const box = document.querySelector<HTMLTextAreaElement>("[data-thread-chat-footer] textarea")
    if (box && !box.disabled) {
      box.focus({ preventScroll: true })
      return
    }
    if (--frames > 0) frame = requestAnimationFrame(attempt)
  })
  return () => cancelAnimationFrame(frame)
}

/** CLICKING A THREAD OPENS IT WITH THE CARET IN ITS PROMPT BOX (maintainer 2026-12-04). On a desktop board only: a phone's thread opens
 *  in a drawer, where a focused box would raise the keyboard over the transcript. */
export function openThreadFocused(slug: string): void {
  if (paneEnabled()) {
    // The thread already in the pane is not mounted again, so nothing would read the flag.
    if (store.paneSlug === slug) focusPaneComposer()
    else focusNextComposer = true
  }
  openThread(slug)
}

/** Bring up what follows `slug`, or the prompt when nothing does. A no-op once the pane has moved on.
 *  A DISMISSAL PUTS THE CARET IN THE NEXT PROMPT BOX (maintainer 2026-12-09): Enter in an empty box presses Mark as done or Snooze, so a queue of finished threads
 *  empties one Enter at a time. */
export function advanceFrom(slug: string, opts?: { dismissed?: boolean }): void {
  if (store.paneSlug !== slug) return
  // Asked first: `left` takes the thread out of the list its place in the queue is read from.
  const next = nextQueuedAfter(slug)
  if (opts?.dismissed) left.set(slug, Date.now())
  if (next) {
    if (opts?.dismissed) focusNextComposer = true
    showInPane(next)
  } else {
    closeDrawersById(store.drawers.filter((d) => !d.closing).map((d) => d.id))
    store.paneSlug = null
  }
}

/** Put back a dismissal the server declined. */
export function reinstate(slug: string): void {
  left.delete(slug)
  showInPane(slug)
}

export function openFirstQueued(): void {
  const first = liveQueue()[0]
  if (first) showInPane(first)
}

/** One step through the queue from wherever the pane is. Off the queue, down is its first item. */
export function stepPane(delta: 1 | -1): void {
  const live = liveQueue()
  const slug = store.paneSlug
  const at = slug ? live.indexOf(slug) : -1
  const target = at === -1 ? (delta === 1 ? live[0] : undefined) : live[at + delta]
  if (target) showInPane(target)
}

// ── a send ────────────────────────────────────────────────────────────────────────────────────────
let sendAndNextArmed = false

/** The one thing a send decides: whether the thread that was sent to stays on screen. It does, unless
 *  the send was ⇧⌘⏎'s. */
export function paneAfterSend(slug: string): void {
  const armed = sendAndNextArmed
  sendAndNextArmed = false
  if (armed) advanceFrom(slug)
}

/** ⇧⌘⏎, and the Send menu's row. With nothing to send it only moves on. */
export function sendAndNext(canSend: boolean, submit: () => void): void {
  focusNextComposer = true
  if (canSend) {
    sendAndNextArmed = true
    submit()
    sendAndNextArmed = false
  } else {
    stepPane(1)
  }
}

// ── the wide layout ───────────────────────────────────────────────────────────────────────────────
// AT 1360PX AND WIDER THE PANE IS THREE COLUMNS (maintainer 2026-11-06): the sidebar's minimum 300,
// the thread's 720 and the rail's 340 add up to exactly 1360, so from there on nothing has to be put away
// to show the rail. Narrower, the sidebar and the rail cannot both stand beside a thread, and only full
// screen brings the rail back. The width is the ladder's `wide` band in lib/breakpoints.ts, measured on the
// page beside the project rail (below).

// The thread's MINIMUM in the three columns, at every Thread width setting: the cap the setting raises is
// lib/fullLayout.ts THREAD_WIDTH_PX, and a wider cap moves this line nowhere (ThreadPane.tsx PaneLayout).
export const PANE_THREAD_PX = 720
export const PANE_SIDEBAR_MAX_PX = 480

// THE 1360 IS THE PAGE'S WIDTH BESIDE THE PROJECT RAIL, NOT THE WINDOW'S (2026-12-07). The pane lives in the
// page RootLayout insets by the rail (`data-page-root`, ProjectRail.tsx railInsetClass), and it asked the
// window: at 1360 beside the labeled rail's 224px the pane had 1136px, the three columns opened anyway, and
// the sidebar sat at its 300 while the thread fell to 496 (measured from 1360 to 1580; maintainer). So the line is read off the page
// root's own content box, which follows every way the inset changes (the rail turned on or off, its style,
// a band, the route) with no second copy of when the rail takes how much. One observer for every caller.
let pageObserver: ResizeObserver | null = null
let observedRoot: HTMLElement | null = null
let pageWide: boolean | null = null
const wideListeners = createListeners()

function measurePageWide(): boolean {
  if (typeof window === "undefined") return false
  const root = document.querySelector<HTMLElement>("[data-page-root]")
  if (!root) return !!window.matchMedia?.(WIDE_QUERY).matches
  const style = getComputedStyle(root)
  return root.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight) >= WIDE_MIN_PX
}

function subscribeWide(callback: () => void): () => void {
  if (typeof window === "undefined" || typeof ResizeObserver !== "function") return () => {}
  // A page root this observer no longer sees (RootLayout remounted, as a hot reload does) is watched afresh.
  const root = document.querySelector<HTMLElement>("[data-page-root]")
  if (root && root !== observedRoot) {
    pageObserver?.disconnect()
    observedRoot = root
    pageObserver = new ResizeObserver(() => {
      const next = measurePageWide()
      if (next === pageWide) return
      pageWide = next
      wideListeners.notify()
    })
    pageObserver.observe(root)
    pageWide = measurePageWide()
  }
  return wideListeners.subscribe(callback)
}

export function isPaneWide(): boolean {
  return pageWide ?? measurePageWide()
}

/** Is the page beside the project rail wide enough for the three columns? Live: a resize across the line, or the rail taking or giving back its width, re-renders. */
export function usePaneWide(): boolean {
  return useSyncExternalStore(subscribeWide, isPaneWide, () => false)
}

// ── full screen ───────────────────────────────────────────────────────────────────────────────────
// FOCUS MODE, AT EVERY WIDTH (maintainer 2026-11-09). The same page with the sidebar put away: no remount, so the transcript
// keeps its place and the prompt box its draft. The address moves to the thread's own path (lib/router.ts),
// a route that renders this same board, so the page under it does not change. The thread column morphs
// through the view transition /full's door already uses (styles.css `thread-chat`), and it is a transition
// rather than animated widths because the column's width is a percentage of the page around it
// (lib/fullLayout.ts layoutVars).
export function setPaneFolded(next: boolean): void {
  if (paneProto.folded === next) return
  morph(() => { Object.assign(paneProto, columnsWhenFolded(next)) })
}

/**
 * The columns the pane takes with the sidebar put away, or back. The setter above applies them, and the
 * address of a control that does it (lib/paneHref.ts) is spelled from them, so the tab a ⌘-click opens and
 * the page a click leaves are the same one.
 */
export function columnsWhenFolded(next: boolean): PaneColumns {
  const { folded, artifacts } = paneProto
  if (folded === next) return { folded, artifacts }
  // Full screen opens with the rail, whatever was chosen about it before (paneRailWanted). And the sidebar
  // back on a window with no room for it and the rail together takes the rail's place: the reverse of
  // showing the rail there, which put the sidebar away (columnsWithRail).
  return { folded: next, artifacts: next || !isPaneWide() ? "default" : artifacts }
}

// THE ARTIFACT RAIL, SHOWN OR PUT AWAY (maintainer 2026-11-09, of the collapse controls on the lines between
// the columns: a dot that opens into a knob). The columns that are left re-centre as
// a pair, and the thread's ops strip comes back above its transcript, as it does wherever no rail stands
// beside it. A choice that matches what the layout does by itself is no choice, and leaves the address
// clean (paneRailWanted). Asked for on a window too narrow for the sidebar and the rail together, the rail
// takes the sidebar's room (maintainer 2026-11-11).
export function setPaneRailShown(next: boolean): void {
  const columns = columnsWithRail(next)
  if (paneProto.artifacts === columns.artifacts && paneProto.folded === columns.folded) return
  morph(() => { Object.assign(paneProto, columns) })
}

/** The columns the pane takes with the artifact rail shown, or put away: columnsWhenFolded's counterpart. */
export function columnsWithRail(next: boolean): PaneColumns {
  const wide = isPaneWide()
  const folded = next && !wide ? true : paneProto.folded
  return { folded, artifacts: next === railByDefault(wide, folded) ? "default" : next ? "shown" : "hidden" }
}

// THE RAIL HAS ROOM BESIDE A THREAD FROM THE SPLIT WIDTH UP (lib/breakpoints.ts SPLIT_QUERY), as on /full: with the
// sidebar beside them only at the three columns' width, full screen from here. Narrower, nothing stands
// beside the thread, so there is nothing to show or hide.
let splitMedia: MediaQueryList | null = null
const splitListeners = createListeners()
function subscribeSplit(callback: () => void): () => void {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return () => {}
  if (!splitMedia) {
    splitMedia = window.matchMedia(SPLIT_QUERY)
    splitMedia.addEventListener("change", splitListeners.notify)
  }
  return splitListeners.subscribe(callback)
}
function isPaneSplit(): boolean {
  if (splitMedia) return splitMedia.matches
  return typeof window !== "undefined" && !!window.matchMedia?.(SPLIT_QUERY).matches
}

/** Is the window wide enough for the rail beside a thread at all? Live, as usePaneWide is. */
export function usePaneSplit(): boolean {
  return useSyncExternalStore(subscribeSplit, isPaneSplit, () => false)
}

function morph(update: () => void): void {
  const apply = () => flushSync(update)
  const start = (document as Document & { startViewTransition?: (update: () => void) => unknown }).startViewTransition
  if (!start || prefersReducedMotion()) apply()
  else start.call(document, apply)
}

/**
 * Show `slug` full screen: the thread already in the pane, or another one, which a sidebar row's card opens
 * straight to full screen. Both changes are one move, so the board goes from what it was to the new thread
 * alone rather than drawing that thread beside the sidebar on the way. A thread opened this way takes the
 * caret, as one opened by its row does (openThreadFocused).
 */
export function foldPane(slug: string): void {
  if (store.paneSlug === slug) return setPaneFolded(true)
  focusNextComposer = true
  if (paneProto.folded) return showInPane(slug)
  morph(() => {
    showInPane(slug)
    Object.assign(paneProto, columnsWhenFolded(true))
  })
}
