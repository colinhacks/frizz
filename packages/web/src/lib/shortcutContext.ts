import { useAppWindow } from "./displayMode.ts"
import { isMacPlatform, type ShortcutContext } from "./shortcuts.ts"

/**
 * The window a shortcut is asked about: this machine's keyboard, and whether the page is in an app window
 * (lib/displayMode.ts) or a tab, following the page if it moves between the two. Without the rail, which
 * only the rail and the sheet ask about (lib/projectRail.ts useProjectRailShowing reads the router, and a
 * tooltip renders in places with none).
 */
export function useShortcutContext(): ShortcutContext {
  const appWindow = useAppWindow()
  return { mac: isMacPlatform(), appWindow }
}
