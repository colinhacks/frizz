import { useLocation } from "react-router"
import { useSnapshot } from "valtio"
import { paneThreadHref } from "./router.ts"
import { columnsWhenFolded, columnsWithRail, paneProto, usePaneWide } from "./threadPane.ts"

// THE ADDRESSES OF THE PANE'S COLUMN CONTROLS (maintainer 2026-12-22): the knobs on the thread's two lines and
// the header's full-screen button. Which columns stand is in the page's address, so a control that changes it
// is a link like any other (AppLink.tsx). They were buttons until then, and ⌘-click on one did nothing.
//
// Its own module because lib/router.ts imports lib/threadPane.ts, and an address needs both. The hooks read
// the location as well as the pane, since the address carries what else the page chose (`projects=`, the label
// filter), and a link must not be a move behind.

function usePaneColumnsLive(): void {
  useLocation()
  useSnapshot(paneProto)
  usePaneWide()
}

/** `slug` in the pane with the sidebar put away (full screen), or beside it. */
export function useFoldedHref(slug: string, folded: boolean): string {
  usePaneColumnsLive()
  return paneThreadHref(slug, columnsWhenFolded(folded))
}

/** `slug` in the pane with the artifact rail shown, or put away. */
export function useRailHref(slug: string, shown: boolean): string {
  usePaneColumnsLive()
  return paneThreadHref(slug, columnsWithRail(shown))
}
