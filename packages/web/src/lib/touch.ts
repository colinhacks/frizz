// THE ONE READ OF "IS A FINGER THE WAY IN", for everything in script that turns on it. `(pointer: coarse)`
// is the query every touch size in styles.css is under, so what the script does and what the page draws
// cannot disagree. The PRIMARY pointer answers: a touch-screen laptop's is its trackpad, and it is a desktop
// here. No `(hover: none)` beside it: Samsung's phones have reported that their touch screen hovers
// (ctrl.blog/entry/css-media-hover-samsung), and they would read as desktops.
export const TOUCH_QUERY = "(pointer: coarse)"

/** Read it when it matters rather than once at load: docking a tablet changes the answer. */
export function isTouchPrimary(): boolean {
  return typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia(TOUCH_QUERY).matches
}
