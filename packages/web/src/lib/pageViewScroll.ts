// EACH VIEW THE PHONE'S PAGE SHOWS KEEPS ITS OWN PLACE IN IT.
//
// The phone board scrolls the window, and every list it draws shares that one offset: each tab, each of
// the Working tab's lists (Running, Snoozed, Done; a page of its own at `/status/archived` until
// 2026-12-02), a status list. Nothing moved the offset when the view changed, so the Done row, tapped from
// far down the Working tab, opened the Done list already that far down; and Back from the Done list
// brought the Working tab back wherever the Done list had been left, not where the reader left it.
//
// So the page's offset is remembered per history entry, together with the view the entry showed. A view
// reached by Back or Forward lands where it was left, when the entry it returns to still showed that view
// (a tab is not in the URL: Back from the Done list after picking another tab lands on that tab, not the
// one the entry was pushed from). Any other change of view starts at its top. An entry that changes
// while the view stays the same — a thread drawer opening over the list, or closing — moves nothing here:
// the overlay's page lock holds the list through it (App.tsx, lib/pageScrollLock).
//
// For this tab alone, in its session storage as well as in memory (lib/sessionMap): a reload keeps the
// tab's history, and Back from the reloaded page returns to an entry that still keeps its place (iOS
// reloads a tab it put away in the background, so this is ordinary on a phone). While the board is mounted the browser's own
// restoration is off, so the reload itself opens at the top.

import { useEffect, useLayoutEffect, useRef } from "react"
import { useLocation, useNavigationType } from "react-router"
import { isPageScrollLocked, pageScrollY, shiftLockedPage } from "./pageScrollLock.ts"
import { loadedEntryKey } from "./historyEntryKey.ts"
import { sessionMap } from "./sessionMap.ts"

type Kept = { view: string; y: number }

const isKept = (value: unknown): value is Kept =>
  typeof (value as Kept | null)?.view === "string" && typeof (value as Kept | null)?.y === "number"

// By history entry (react-router's location key, which a Back or Forward returns). Bounded, oldest out, and
// written as the page goes away (a reload, a tab put in the background), not on every scroll.
const kept = sessionMap("frizz.pageViewScroll", 50, isKept)
const writeKept = () => kept.save()

// Whether a board has mounted since this document loaded: the first board mounted on the entry it loaded on
// (lib/historyEntryKey) is the load or the reload.
let mountedBefore = false

function keep(entry: string, view: string, y: number): void {
  kept.set(entry, { view, y })
}

// Set by a caller whose own navigation must start the next view at its top even when it is a Back (a tab
// tapped from a status list), and spent by the next change of view.
let topNext = false

/** Start the next view the page shows at its top, whatever it kept. */
export function landNextViewAtTop(): void {
  topNext = true
}

/**
 * Where the page lands when it starts showing `view`: the offset `entry` kept for it when the reader came
 * back to that entry by Back or Forward (`popped`) and it still showed this view, and otherwise the top.
 */
export function viewLanding(kept: Kept | undefined, view: string, popped: boolean): number {
  return popped && kept && kept.view === view ? kept.y : 0
}

function scrollPageTo(y: number): void {
  // Under the overlay lock the window cannot scroll, and the unlock puts back the body's offset.
  if (isPageScrollLocked()) shiftLockedPage(y - pageScrollY())
  else window.scrollTo({ top: y, left: 0, behavior: "auto" })
}

/** Keep the window's offset per history entry and `view`, and land each change of view (see above). */
export function usePageViewScroll(view: string): void {
  const { key: entry } = useLocation()
  const navigation = useNavigationType()
  const shown = useRef<{ entry: string; view: string } | null>(null)

  useEffect(() => {
    const onScroll = () => {
      if (shown.current) keep(shown.current.entry, shown.current.view, pageScrollY())
    }
    const onHide = () => {
      if (document.visibilityState === "hidden") writeKept()
    }
    window.addEventListener("scroll", onScroll, { passive: true })
    window.addEventListener("pagehide", writeKept)
    document.addEventListener("visibilitychange", onHide)
    // The browser's own restoration puts an entry's offset back on Back whatever view the entry now shows
    // (a tab picked on the way back is not in the URL), and lands after this hook's. One writer.
    history.scrollRestoration = "manual"
    return () => {
      window.removeEventListener("scroll", onScroll)
      window.removeEventListener("pagehide", writeKept)
      document.removeEventListener("visibilitychange", onHide)
      writeKept()
      // Back to the browser's, and not to whatever the entry said at mount: the mode is kept per history
      // entry, through a reload too, so an entry this board had already made manual handed "manual" on to
      // the next page it opened. Nothing else in the app turns it off.
      history.scrollRestoration = "auto"
    }
  }, [])

  // Whether the entry on screen was reached by Back or Forward, until the view changes: the router's
  // location and the store's view (lib/router applyPath) land in separate renders, the entry first.
  const popped = useRef(false)

  useLayoutEffect(() => {
    const previous = shown.current
    shown.current = { entry, view }
    if (previous?.entry !== entry) popped.current = navigation === "POP"
    if (previous === null) {
      // Mounting: only a return to an entry this tab remembers moves the page (Back from a page that
      // replaced the board). A load or a reload opens at the top, before the board has drawn a row, and the
      // entry it reloaded keeps that as its place rather than one the reader can no longer see.
      const loading = !mountedBefore && entry === loadedEntryKey
      mountedBefore = true
      if (loading) {
        kept.delete(entry)
        return
      }
      const landing = kept.get(entry)
      if (popped.current && landing?.view === view) scrollPageTo(landing.y)
      return
    }
    if (previous.view === view) return
    scrollPageTo(topNext ? 0 : viewLanding(kept.get(entry), view, popped.current))
    popped.current = false
    topNext = false
  }, [entry, view, navigation])
}
