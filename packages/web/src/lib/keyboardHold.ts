// HOLDING THE PHONE'S KEYBOARD UP FOR A FIELD THAT IS NOT ON SCREEN YET.
//
// iOS raises the software keyboard only for a focus() made inside the tap, and it then scrolls the page
// until the focused field shows. The phone's new-thread page slides up from below the screen
// (lib/sheetMotion.tsx), so its prompt, focused in the tap, was a whole screen below the viewport: iOS
// panned the visual viewport down to it, and the page settled with its header and prompt off the top and
// only the tool row showing, on the keyboard (2026-12-01, on a real iPhone).
//
// So the tap focuses a stand-in instead: an invisible field already ON screen, at the top, which iOS has
// no reason to scroll for and raises the keyboard for. When the page has arrived, the prompt takes the
// focus from it (handKeyboardTo). A focus moved from one field to another keeps the keyboard up on iOS,
// inside a tap or not, so the keyboard never drops between the two. A stand-in nobody takes the focus
// from lets go of it after a moment, which puts the keyboard away.

let field: HTMLInputElement | null = null
let release: ReturnType<typeof setTimeout> | undefined

/** Longer than any page's entrance (420ms), so a slow frame never drops the keyboard before the handoff. */
const HOLD_MS = 1500

function drop(): void {
  clearTimeout(release)
  release = undefined
  const held = field
  field = null
  if (!held) return
  if (document.activeElement === held) held.blur()
  held.remove()
}

/** Inside a tap, before the layer whose field is to take the keyboard mounts: raise the keyboard on a stand-in. */
export function holdKeyboard(): void {
  if (typeof document === "undefined") return
  drop()
  const input = document.createElement("input")
  input.type = "text"
  input.tabIndex = -1
  input.setAttribute("aria-hidden", "true")
  input.setAttribute("autocomplete", "off")
  input.setAttribute("data-keyboard-hold", "")
  // On screen, at its top, so iOS has nothing to scroll for; invisible and untouchable. 16px, or iOS zooms
  // the page into it.
  input.style.cssText = "position:fixed;top:0;left:0;width:1px;height:1px;margin:0;padding:0;border:0;opacity:0;font-size:16px;pointer-events:none;caret-color:transparent;"
  document.body.appendChild(input)
  input.focus({ preventScroll: true })
  field = input
  release = setTimeout(drop, HOLD_MS)
}

/** Focus `el`, taking the keyboard from the stand-in if one holds it, and put the stand-in away. */
export function handKeyboardTo(el: HTMLElement | null | undefined): void {
  el?.focus({ preventScroll: true })
  drop()
}
