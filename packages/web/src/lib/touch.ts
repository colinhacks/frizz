import { useMediaQuery } from "./mediaQuery.ts"

// THE ONE READ OF "IS A FINGER THE WAY IN", for everything in script that turns on it. `(pointer: coarse)`
// is the query every touch size in styles.css is under, so what the script does and what the page draws
// cannot disagree. The PRIMARY pointer answers: a touch-screen laptop's is its trackpad, and it is a desktop
// here. No `(hover: none)` beside it: Samsung's phones have reported that their touch screen hovers
// (ctrl.blog/entry/css-media-hover-samsung), and they would read as desktops.
export const TOUCH_QUERY = "(pointer: coarse)"

/** Read it when it matters rather than once at load: docking a tablet changes the answer. For a handler,
 *  inline, at the moment it runs. */
export function isTouchPrimary(): boolean {
  return typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia(TOUCH_QUERY).matches
}

/** The same answer for what a component DRAWS, re-rendering when it changes. The stylesheet's
 *  `pointer-coarse:` sizes follow a docked or undocked tablet at once, so a branch in a render that read
 *  the answer once (at load, or at its last render) drew one half of the page for a finger and the other
 *  for a mouse (TranscriptComments kept a module constant until 2026-12-01). `touchRead.guard.test.ts`
 *  refuses the read stored in a variable, which is how a render or a module keeps a stale one. */
export function useTouchPrimary(): boolean {
  return useMediaQuery(TOUCH_QUERY)
}
