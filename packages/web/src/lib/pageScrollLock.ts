// The PAGE scroll lock, and reading the page's offset through it.
//
// While any overlay is open on a PHONE, App pins the page with the body-fixed dance (`body{position:fixed;
// top:-y}`); a desktop locks with `overflow: hidden` and moves nothing (App.tsx says why each). Two
// consequences of the pin bite anything that wants to scroll the page WHILE a drawer is on screen or
// sliding out:
//
//   1. The page no longer follows the document's scroll: `window.scrollTo` moves nothing on screen.
//      Every measurement has to come off the lock's own offset, never `window.scrollY`.
//   2. The unlock RESTORES the offset, so even a scroll that did land would be undone. (Restores it
//      corrected for the reader's row: whatever moved it while the page was pinned — a row arriving
//      above it, or growing — is made up on the way back, lib/readerPin.)
//
// A scroll requested under the lock used to park its landing here for the unlock, so a sidebar row could
// dismiss the open drawer and still scroll the board to its queue card. The cards went with the one-thread
// pane (2026-11-09), and with them the only caller.
//
// THE ROOT PIN IS THE SAME LOCK, ONE LEVEL IN. The phone's Settings sheet moves the page itself (it recedes
// behind the sheet, lib/settingsSheetMotion), and a transform on the page needs `#root` pinned to the
// viewport rather than the body, with its content lifted by the offset (`margin-top: -y` on the page,
// the element routes.tsx marks `data-page-root`). While that pin is held it owns the offset: everything here reads and moves the root's, whatever
// the body holds beneath it, and releasing it hands the offset down to the body lock if one is still held,
// or to the window. It ran beside this module until 2026-12-01, where nothing here could see it: under it
// the page read as unlocked at offset 0, App took no lock of its own (the pinned document had no scroll
// range left), so a row that arrived above the reader while Settings was open moved them; and opened over
// a thread drawer, it pinned the board at its top.
//
// THE DOCUMENT KEEPS ITS HEIGHT UNDER EITHER PIN (2026-12-22, `holdDocumentHeight`). A pin takes the page out
// of flow, and the document used to collapse to one window with it. iOS Safari grows its shrunken toolbar
// back over a page with nothing to scroll, so opening Settings or a thread from a scrolled list resized the
// window about 80ms in, halfway up the sheet's rise: the toolbar jumped from small to full in one frame and
// every fixed box was laid out again under a moving layer. Held at its height, the document stays where the
// reader scrolled it and the toolbar stays as it was. What a finger could still scroll behind the overlay is
// empty: everything on screen is fixed, and the unlock puts the offset back.
//
// UNTIL A TEXT FIELD TAKES THE FOCUS, which lets the height go. As its keyboard rises iOS Safari scrolls a page
// that can scroll to center the field, fixed or not, and then leaves the fixed boxes that far off the screen:
// search opened over a scrolled list stood 169px too high, its field out of sight (2026-12-22, on a real iPhone).
// The toolbar has nothing to hold still for by then, since the keyboard is coming up over it. The height stays
// let go until the last pin is released, as a page that grew back would only be scrolled again.
//
// LET GO, IT COMES DOWN TO THE WINDOW AS IT STOOD WHEN PINNED, never to the root's own 100%. That percentage is
// the window with Safari's toolbar full, and a fixed box is never laid out past the document's end: WebKit cuts
// the visible rect to the document's bounds before it sizes one (WKWebViewIOS.mm _createVisibleContentRectUpdate).
// Over a scrolled list the toolbar is shrunken and stays so once the keyboard is down again, so every layer ended
// a toolbar short of the screen: the new-thread page's attach tray stood 90px above the bottom edge of an iPhone
// (2026-12-23). One window tall either way, the page still has nothing to scroll.

// The document scroll offset, whether or not the page is locked. Under the lock the body is shifted
// up by the captured offset, so `-body.style.top` is the real scrollY and every getBoundingClientRect
// is already relative to it.
export function pageScrollY(): number {
  if (rootPin) return rootPin.y
  if (typeof document === "undefined" || !document.body) return typeof window === "undefined" ? 0 : window.scrollY
  const top = isPageScrollLocked() ? Number.parseFloat(document.body.style.top) : Number.NaN
  return Number.isNaN(top) ? window.scrollY : -top
}

// Whether the page has anything to lock: it is scrolled, or it is taller than the window. App pins the
// phone's page only when this is true (see App.tsx for why pinning a page with nothing to scroll is not
// free).
export function pageHasScrollRange(): boolean {
  // Pinned, the document's height is the one it was held at; the root's own content is the page. (Its
  // scrollHeight counts what lies below the lifted top, so at offset 0 it is the whole page.)
  if (rootPin) return rootPin.y > 0 || rootPin.root.scrollHeight > window.innerHeight
  if (typeof window === "undefined" || typeof document === "undefined" || !document.documentElement) return false
  return window.scrollY > 0 || document.documentElement.scrollHeight > window.innerHeight
}

export function isPageScrollLocked(): boolean {
  return rootPin !== null || isBodyLocked()
}

function isBodyLocked(): boolean {
  return typeof document !== "undefined" && document.body?.style.position === "fixed"
}

// Scroll the LOCKED page by `delta`, as an unlocked page would be scrolled: the pinned body moves by it,
// so what is on screen under the overlay holds still (lib/readerPin: a row arriving above the reader
// while a thread is open over the phone's list). The unlock restores the offset the body then holds.
export function shiftLockedPage(delta: number): void {
  if (rootPin) setRootPinY(rootPin, rootPin.y + delta)
  else if (isBodyLocked()) document.body.style.top = `-${Math.max(0, pageScrollY() + delta)}px`
}

// What brings a phone's keyboard up.
const TEXT_FIELD = "textarea, [contenteditable='true'], input:not([type=checkbox], [type=radio], [type=range], [type=color], [type=file], [type=button], [type=submit])"

let heightHolds = 0
/** The window's height as the first hold was taken: before any keyboard, and with the toolbar as the reader has it. */
let heldWindow = 0
let letGoForTyping = false

/** Keep the document as tall as it is now until every hold is released (see the header). */
function holdDocumentHeight(): () => void {
  if (heightHolds++ === 0) {
    const html = document.documentElement
    heldWindow = window.innerHeight
    html.style.minHeight = `${html.scrollHeight}px`
    document.addEventListener("focusin", letHeightGoForTyping, true)
    letHeightGoForTyping()
  }
  return () => {
    if (--heightHolds > 0) return
    letGoForTyping = false
    document.documentElement.style.minHeight = ""
    document.removeEventListener("focusin", letHeightGoForTyping, true)
  }
}

function letHeightGoForTyping(): void {
  if (!document.activeElement?.matches(TEXT_FIELD)) return
  letGoForTyping = true
  document.documentElement.style.minHeight = `max(100%, ${heldWindow}px)`
  document.removeEventListener("focusin", letHeightGoForTyping, true)
}

/**
 * How far the document can be scrolled. None once a pinned page has let its height go for typing, though it then
 * stands taller than the root's `clientHeight`: on iOS that is the window with the toolbar full.
 */
export function documentScrollRange(): number {
  if (letGoForTyping) return 0
  const root = document.documentElement
  return Math.max(0, root.scrollHeight - root.clientHeight)
}

/**
 * Pin the body at the page's offset: the phone's page lock (App.tsx says why the phone pins). Returns the
 * unlock, which lands the page at the offset the lock then holds plus `drift` (see `unpinPageRoot`), or at its
 * top for `null`, when the page under the overlay is no longer the one it locked: the window is still scrolled
 * to where that one stood.
 */
export function pinPageBody(): (drift: number | null) => void {
  const y = pageScrollY()
  const { style } = document.body
  const release = holdDocumentHeight()
  // Important, over a modal Radix layer's own lock: react-remove-scroll holds a locked body `position: relative
  // !important`, which on a document still scrolled to the offset would lift the page by it a second time.
  style.setProperty("position", "fixed", "important")
  Object.assign(style, { top: `-${y}px`, left: "0", right: "0", width: "100%" })
  return (drift) => {
    const held = pageScrollY()
    Object.assign(style, { position: "", top: "", left: "", right: "", width: "" })
    release()
    window.scrollTo(0, drift === null ? 0 : Math.max(0, held + drift))
  }
}

type RootPin = { root: HTMLElement; first: HTMLElement | null; y: number; rootStyle: string | null; firstMargin: string; releaseHeight: () => void }

let rootPin: RootPin | null = null

function setRootPinY(pin: RootPin, y: number): void {
  pin.y = Math.max(0, y)
  if (pin.first) pin.first.style.marginTop = `${-pin.y}px`
}

/**
 * Pin `#root` to the viewport at the page's offset, so a transform on it moves the page as the reader sees
 * it (see the header). Seeded from `pageScrollY()`, so a page the body lock already holds stays where it
 * is. Returns `#root`, or null when there is none or the root is already pinned: one owner at a time.
 */
export function pinPageRoot(): HTMLElement | null {
  if (rootPin || typeof document === "undefined") return null
  const root = document.getElementById("root")
  if (!root) return null
  // The page is the element routes.tsx marks, never `#root`'s first child: with the project rail on,
  // that is the rail's `display: contents` wrapper, which a margin does not move, so the board behind the
  // sheet showed its top and closing landed the reader at the top every time (colinhacks/frizz#140).
  const first = root.querySelector<HTMLElement>(":scope > [data-page-root]")
  const y = pageScrollY()
  rootPin = { root, first, y, rootStyle: root.getAttribute("style"), firstMargin: first?.style.marginTop ?? "", releaseHeight: holdDocumentHeight() }
  Object.assign(root.style, { position: "fixed", inset: "0", overflow: "hidden" })
  setRootPinY(rootPin, y)
  return root
}

/**
 * Release the root pin, putting back `#root`'s style attribute as it was before the pin (whatever the
 * pinning overlay drew on it goes too), and land the page at the pin's offset plus `drift`: how far the
 * reader's row moved while the pin was held, measured by the caller while still pinned (lib/readerPin).
 * The landing goes to the body lock when one is still held beneath, or else to the window.
 */
export function unpinPageRoot(drift = 0): void {
  const pin = rootPin
  if (!pin) return
  rootPin = null
  if (pin.rootStyle === null) pin.root.removeAttribute("style")
  else pin.root.setAttribute("style", pin.rootStyle)
  if (pin.first) pin.first.style.marginTop = pin.firstMargin
  pin.releaseHeight()
  const y = Math.max(0, pin.y + drift)
  if (isBodyLocked()) document.body.style.top = `-${y}px`
  else window.scrollTo(0, y)
}
