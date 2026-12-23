// A TAB NOBODY HAS LOOKED AT FOR A LONG TIME GIVES ITS MEMORY BACK.
//
// A hidden board costs 75 to 120 MB when it is new and more as it runs (a median of 144 MB and a p90 of 339
// over 84 tabs that were 3 to 24 hours old, 2026-12-22), and a person who opens threads in tabs has dozens.
// Chrome's Memory Saver would unload them after two hours, but it keeps any tab whose site may send
// notifications, any tab that was ever typed in, and any tab whose title changed while it was hidden
// (discard_eligibility_policy.cc; each proved in Chrome for Testing), and its timer fires once per hide and
// never again. Frizz meets the first in every tab and the other two in most, so it does this itself: the tab
// goes to a tiny page (parked.html) that keeps the tab's address, title and history entry, and loads the
// board again the moment somebody looks at it. That is a reload with its second half put off, so everything a
// reload keeps is kept: drafts, the place in each thread, the panel arrangement in the address.
//
// WHY A PAGE AND NOT AN EMPTIED BOARD. Memory comes back when the PROCESS exits. A board that closed its
// socket and dropped its caches, or went to about:blank, stayed at 85 to 110 MB for as long as it was
// watched, because the renderer it ran in lived on. The parked page is served cross-origin isolated
// (server/local-origin.ts PARKED_PAGE_HEADERS), which no browser may run in the process of a page that is not:
// the tab gets a new process of about 15 MB, and the old one exits.
//
// Notifications go on: one parked tab per project listens for all of them (src/parked.ts).

import { store } from "../store.ts"
import { writesInFlight } from "../api/rpc.ts"
import { listeningTo } from "../api/socket.ts"
import { FRIZZ_ROUTE_PREFIX } from "@frizz/shared"
import { CONSOLE_PATH, PROJECT_PREFIX } from "./base-path.ts"
import { navigate } from "./navigation.ts"
import { notificationsHoldTab } from "./notifications.ts"
import { dropParkedTab, keepParkedTab, PARKED_PAGE, type ParkedTab } from "./parkedTab.ts"
import { threadKey } from "./threadKey.ts"
import { hasUnsavedText, watchTyping } from "./unsavedText.ts"

/**
 * How long a tab stays hidden before it parks. Under Memory Saver's two hours at its strongest, so that where
 * nothing else protects the tab (notifications never allowed) Chrome finds the parked page at its one look and
 * unloads that too.
 */
export const PARK_AFTER_MS = 90 * 60_000
/** How often a hidden tab adds up its time. Hidden pages' timers run at most once a minute. */
const LOOK_EVERY_MS = 5 * 60_000
const HIDDEN_KEY = "frizz-hidden-ms"

/**
 * The hidden time so far, `gap` after the last look. A look that comes much later than it was due is a
 * machine that slept or a phone that suspended the page, and none of that was somebody working elsewhere:
 * a laptop opened in the morning must not find the tab in front of it parked.
 */
export function hiddenTime(before: number, gap: number): number {
  return before + Math.max(0, Math.min(gap, 2 * LOOK_EVERY_MS))
}

// In sessionStorage, so that a hidden tab the board reloads onto a new build goes on counting.
function readHidden(): number {
  try {
    return Number(sessionStorage.getItem(HIDDEN_KEY)) || 0
  } catch {
    return 0
  }
}

function writeHidden(ms: number): void {
  try {
    if (ms > 0) sessionStorage.setItem(HIDDEN_KEY, String(ms))
    else sessionStorage.removeItem(HIDDEN_KEY)
  } catch {
    // Storage refused: this tab cannot carry its address to the parked page either, and never parks.
  }
}

/** Something a reload would lose or cut off, by name, or null when the tab may park. */
export function heldBy(): string | null {
  // An installed app's window is a window, not a tab in a pile: Chrome exempts it from Memory Saver too.
  if (matchMedia("(display-mode: standalone)").matches) return "an app window"
  if (store.controlPlaneState !== "ready") return "a restart"
  if (writesInFlight() > 0) return "a write in flight"
  if (hasUnsavedText()) return "unsaved text"
  if (notificationsHoldTab()) return "a notification"
  if ([...document.querySelectorAll<HTMLMediaElement>("video, audio")].some((media) => !media.paused)) return "playing media"
  // What the address does not hold, a reload closes: a file or a picture being read, a dialog, a panel over
  // the thread. (A thread's own drawer is in the address.)
  if (store.filePanels.length > 0 || store.lightbox || store.drawers.some((drawer) => drawer.kind !== "thread")) return "an open file or panel"
  if (store.showSettings || store.showNewThread || store.showGithubPicker || store.showPalette || store.showShortcuts) return "an open dialog"
  return null
}

function describeTab(): ParkedTab {
  const { console: everything, projects } = listeningTo()
  const icon = document.querySelector<HTMLLinkElement>('link[rel="icon"]')?.href
  return {
    url: location.pathname + location.search + location.hash,
    state: history.state as unknown,
    title: document.title,
    ...(icon?.startsWith("data:") ? { icon } : {}),
    projects,
    ...(everything ? { everyProject: { list: `${FRIZZ_ROUTE_PREFIX}/rpc/projectsList`, open: `${FRIZZ_ROUTE_PREFIX}/rpc/projectsRailCounts` } } : {}),
    socket: `${FRIZZ_ROUTE_PREFIX}/{project}/ws`,
    // The address a thread opened from this page has: beside the Console's list, or on its project's board.
    thread: everything ? `${CONSOLE_PATH}?thread=${threadKey("{project}", "{slug}")}` : `${PROJECT_PREFIX}/{project}?thread={slug}`,
  }
}

/** Is there a parked page to go to? A server from before it answers with the board, and one that is down with
 *  nothing: sent there, the tab would sit on the browser's own error page. */
async function parkedPageServed(): Promise<boolean> {
  try {
    const res = await fetch(PARKED_PAGE, { cache: "no-store", signal: AbortSignal.timeout(10_000) })
    return res.ok && (await res.text()).includes("data-frizz-parked")
  } catch {
    return false
  }
}

let parking = false

async function park(): Promise<void> {
  if (parking || heldBy() !== null) return
  parking = true
  try {
    if (!(await parkedPageServed()) || !document.hidden || heldBy() !== null) return
    if (!keepParkedTab(describeTab())) return
    if (!navigate(PARKED_PAGE, { replace: true, reason: "this tab has been hidden for a long time" })) dropParkedTab()
  } finally {
    parking = false
  }
}

/** Watch how long this tab is hidden, and park it once it has been long enough. Called once (main.tsx). */
export function startParking(): void {
  dropParkedTab()
  watchTyping()
  let lookedAt = 0
  let timer: ReturnType<typeof setInterval> | undefined
  const look = () => {
    if (!document.hidden) return
    const now = Date.now()
    const hidden = hiddenTime(readHidden(), now - lookedAt)
    lookedAt = now
    writeHidden(hidden)
    // Asked again at every look: what holds a tab now (a draft being saved, a server restarting) may not in
    // five minutes.
    if (hidden >= PARK_AFTER_MS) void park()
  }
  const turned = () => {
    clearInterval(timer)
    if (!document.hidden) return writeHidden(0)
    lookedAt = Date.now()
    look()
    timer = setInterval(look, LOOK_EVERY_MS)
  }
  document.addEventListener("visibilitychange", turned)
  // Opened or reloaded in the background: it counts from here, or from where the last document left off.
  turned()
}
