import { flushSync } from "react-dom"
import { isIOSWebKit } from "./iosWebKit.ts"
import { keyboardInsetFrom } from "./keyboardInset.ts"

// A FIELD PUT UP FOR TYPING IS FOCUSED INSIDE THE TAP THAT ASKED FOR IT.
//
// iOS raises its keyboard only for a focus made while the tap is still being handled. A focus made a frame
// later (`requestAnimationFrame`), on a timer, after a network answer, or after a sheet's history pop
// (lib/backDismiss.ts `dismiss(then)`) puts the caret in the field and leaves the keyboard down, so the
// operator has to tap the field a second time. Every phone flow that brings up a field did one of those
// until 2026-12-01: renaming a project from its sheet (colinhacks/frizz#155), renaming a thread from its ⋯
// sheet and from its title, a Goal's switches, and taking back a queued message.
//
// So a tap that brings up a field calls this: `commit` renders the field (it runs under flushSync, so the
// field is in the DOM when it returns), and the field is focused before the handler returns. A field that
// is already mounted needs no `commit`. A field that ARRIVES WITH MOTION (the phone's new-thread page slides
// up from below the screen) takes `holdKeyboard` in the tap and `handKeyboardTo` once it has arrived, below.
// lib/focusInTap.guard.test.ts fails on a `.focus(` made from a frame, a timer, a promise or a sheet's
// `dismiss(then)`, outside its short list of focuses that bring up no field for typing.
export function focusInTap(
  field: () => HTMLInputElement | HTMLTextAreaElement | null | undefined,
  options: { commit?: () => void; select?: boolean; caretAtEnd?: boolean } = {},
): void {
  if (options.commit) flushSync(options.commit)
  const el = field()
  if (!el) return
  el.focus()
  // `setSelectionRange`, not `select()`: iOS Safari ignores `select()` on a field it has just focused.
  if (options.select) el.setSelectionRange(0, el.value.length)
  else if (options.caretAtEnd) el.setSelectionRange(el.value.length, el.value.length)
}

// HOLDING THE KEYBOARD UP FOR A FIELD THAT IS NOT ON SCREEN YET.
//
// iOS also scrolls the page until a focused field shows. The phone's new-thread page slides up from below
// the screen (lib/sheetMotion.tsx), so its prompt, focused in the tap, was a whole screen below the
// viewport: iOS panned the visual viewport down to it, and the page settled with its header and prompt off
// the top and only the tool row showing, on the keyboard (2026-12-01, on a real iPhone).
//
// So the tap focuses a stand-in instead: an invisible field already ON screen, at the top, which iOS has no
// reason to scroll for and raises the keyboard for. When the page has arrived, the prompt takes the focus
// from it (handKeyboardTo). A focus moved from one field to another keeps the keyboard up on iOS, inside a
// tap or not, so the keyboard never drops between the two. A stand-in nobody takes the focus from lets go
// of it after a moment, which puts the keyboard away. It is hidden from assistive tech, and out of the tab
// order, for the half second it exists.

let standIn: HTMLInputElement | null = null
let release: ReturnType<typeof setTimeout> | undefined

/** Longer than any page's entrance (lib/sheetMotion PAGE_IN_MS), so a slow frame never drops the keyboard before the
 *  handoff. Counted from the frame that entrance starts on: counted from the tap, a keyboard a second in coming left
 *  the slide no room, and went down again as the page arrived. */
const HOLD_MS = 1500

// SAFARI DRAWS NOTHING WHILE IT RAISES THE KEYBOARD: 120 to 250ms, and about a second the first time after it
// launches (real taps, iOS 27 simulator, 2027-01-02). A slide begun by then stood frozen partway, or was over
// before it was seen. The visual viewport's resize is sent as the keyboard starts up, which is as that ends, so
// every sheet such a tap opens waits for it (lib/sheetMotion useSheetPhase).
let rising: Promise<void> | undefined
/** Past this the slide goes without it: a hardware keyboard raises none on screen. Short of that first second on
 *  purpose: timers run through Safari's pause and frames do not (WebKit's RemoteLayerTreeDrawingArea waits for its
 *  UI process to ask for each), so a slide let go early still starts after it. */
const RISE_MS = 350

/** Whether a keyboard is on the screen now. */
function keyboardUp(): boolean {
  const visual = window.visualViewport
  return visual !== null && keyboardInsetFrom({ pinnedBottom: document.documentElement.clientHeight, visual }) > 0
}

/** Whether the last page that held the keyboard arrived with one up. With a hardware keyboard none comes, and only
 *  the first page waits to find that out. */
let comes = true

/** The keyboard the last tap asked for, settled once it is coming up. Undefined when nothing is waiting on one. */
export const keyboardRising = (): Promise<void> | undefined => rising

function awaitRise(): Promise<void> | undefined {
  const viewport = window.visualViewport
  // None to wait for when one is up already, as for New thread picked in the phone's search.
  if (!viewport || !isIOSWebKit() || !comes || keyboardUp()) return undefined
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer)
      viewport.removeEventListener("resize", done)
      resolve()
    }
    const timer = setTimeout(done, RISE_MS)
    viewport.addEventListener("resize", done)
  })
}

/** Put the stand-in away, and the keyboard with it if nothing has taken it: its time is up, or the layer it was
 *  held for has closed first. */
export function dropStandIn(): void {
  clearTimeout(release)
  release = undefined
  rising = undefined
  const held = standIn
  standIn = null
  if (!held) return
  if (document.activeElement === held) held.blur()
  held.remove()
}

/** Inside a tap, before the layer whose field is to take the keyboard mounts: raise the keyboard on a stand-in. */
export function holdKeyboard(): void {
  if (typeof document === "undefined") return
  dropStandIn()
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
  rising = awaitRise()
  input.focus({ preventScroll: true })
  standIn = input
  const hold = () => {
    if (standIn === input) release = setTimeout(dropStandIn, HOLD_MS)
  }
  if (rising) void rising.then(() => requestAnimationFrame(hold))
  else hold()
}

/**
 * Focus `el`, taking the keyboard from the stand-in if one holds it, and put the stand-in away. What was typed before
 * the page arrived went into the stand-in, so it is typed into `el` at its caret: beside a draft it already holds, and
 * never over a selection that draft was left with.
 */
export function handKeyboardTo(el: HTMLInputElement | HTMLTextAreaElement | null | undefined): void {
  const typed = standIn?.value
  // Only of a keyboard that was asked for: a page opened with files has none to wait for, and says nothing of the next.
  if (standIn) comes = keyboardUp()
  el?.focus({ preventScroll: true })
  dropStandIn()
  if (!el || !typed) return
  // Once the effect that called this is done, and before the next key. Inside it, React puts the old words back before
  // it draws the new ones, and the caret went to the end of the draft.
  queueMicrotask(() => {
    const caret = el.selectionEnd ?? el.value.length
    el.setSelectionRange(caret, caret)
    document.execCommand("insertText", false, typed)
  })
}
