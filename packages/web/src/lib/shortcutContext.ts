import { useAppWindow } from "./displayMode.ts"
import { isMacPlatform, type ShortcutContext } from "./shortcuts.ts"

/**
 * The window a shortcut is asked about: this machine's keyboard, and whether the page is in an app window
 * (lib/displayMode.ts) or a tab, following the page if it moves between the two.
 */
export function useShortcutContext(): ShortcutContext {
  const appWindow = useAppWindow()
  return { mac: isMacPlatform(), appWindow }
}
