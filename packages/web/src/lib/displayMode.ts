import { matchesMedia, useMediaQuery } from "./mediaQuery.ts"

// IS THIS PAGE IN ITS OWN APP WINDOW, OR IN A BROWSER TAB? The answer decides which chords Frizz may take
// (lib/shortcuts.ts): in a tab, ⌘1–⌘9 / Ctrl+1–9 switch the browser's tabs and ⌘, opens the browser's own
// settings, so Frizz leaves them alone; a window with no tabs has no use for them, and there they are
// Frizz's (2026-11-30).
//
// THREE DISPLAY MODES COUNT, all of them an installed web app's window with no tab strip:
//   · `standalone` — what `frizz --app` installs Frizz as (src/browser.ts changes the app's display mode
//     to "standalone"), and an app installed from the browser's own menu.
//   · `window-controls-overlay` — the same window with its title bar handed to the page. Still no tabs.
//   · `minimal-ui` — an installed app that keeps back and reload, and no tab strip either.
// TWO DO NOT:
//   · `fullscreen` — a TAB matches it too, in the browser's own full screen, and that tab still answers
//     ⌘1 by switching tabs.
//   · `browser`, and the experimental `tabbed` — a window WITH tabs, which is the very case to leave alone.
//
// A media query rather than a flag read once, because the answer can change under an open page: Chrome
// moves a tab into its own window when the app is installed from that tab, and "Open in browser" moves it
// back, keeping the page. `useAppWindow` follows it.
export const APP_WINDOW_QUERY =
  "(display-mode: standalone), (display-mode: window-controls-overlay), (display-mode: minimal-ui)"

/** In an installed app window right now, for a key handler outside React's render. */
export function isAppWindow(): boolean {
  return matchesMedia(APP_WINDOW_QUERY)
}

/** In an installed app window, following the page as it moves between a tab and a window. */
export function useAppWindow(): boolean {
  return useMediaQuery(APP_WINDOW_QUERY)
}
