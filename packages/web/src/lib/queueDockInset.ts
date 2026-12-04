import { createListeners } from "./listeners.ts"

// THE BAND AT THE BOTTOM OF THE SCREEN THAT THE QUEUE'S DOCKED PROMPT BOXES COVER, published as
// `--queue-dock-inset` on <html> so everything else that lives at the viewport bottom stands clear of it:
//
// - the page's `scroll-padding-bottom` (styles.css), so a control focused by Tab under a dock is
//   scrolled out from beneath it rather than left hidden behind the box that covers it;
// - the toaster (Toaster.tsx), which sat on top of the dock's send button and Goal.
//
// The /full thread page publishes its prompt box's footer the same way while it is one column
// (StandaloneThreadPage): below the split, the window's bottom-right corner is that box's Send.
//
// Every queue card docks its own box; they are all the same shape, so the tallest one is the inset. A
// textarea grows to its 220px cap while the operator types, which is why this observes rather than
// reading the height once. No card, no dock: the inset is 0.
//
// The phone never renders a queue card, but its board's bottom bar holds the same edge (MobileBoard,
// trackBottomFloat below). The floating "New thread" button it replaced (2026-11-29) did too: a toast
// there covered 59-69% of the button, and an Undo toast's pill took a tap meant for it (2026-11-01).
//
// A layer drawn over the whole board COVERS those floats (coverBottomFloats): the phone's Settings sheet hides
// the bar and the +, and a toast still lifted above them stood a third of the way up the sheet, over nothing
// (2026-12-04). While one is up the floats count for nothing, and the toast sits at the bottom again. The
// same holds for a thread drawer's prompt box under it, which the toaster clears on its own (bottomCovered).
// Every ui/ModalSurface takes one while it is open, so a full-screen surface needs nothing of its own. A sheet
// whose own buttons sit on the bottom edge takes none, and a toast keeps the lift that clears them: the
// phone's answer sheet over a drawer (`holdsBottomEdge`), and every MobileBottomSheet. A surface that can measure
// its own bottom row publishes it instead (trackLayerEdge), and no cover hides that: the GitHub picker's page
// can open over Settings (from its sign-in), whose cover would otherwise drop a toast onto Start.
const heights = new Map<string, number>()
const coverListeners = createListeners()
const floats = new Set<string>()
const covers = new Set<string>()

function publish(): void {
  const standing = [...heights].filter(([key]) => covers.size === 0 || !floats.has(key)).map(([, height]) => height)
  const inset = standing.length === 0 ? 0 : Math.max(...standing)
  if (inset > 0) document.documentElement.style.setProperty("--queue-dock-inset", `${inset}px`)
  else document.documentElement.style.removeProperty("--queue-dock-inset")
}

export function trackQueueDock(slug: string, dock: HTMLElement): () => void {
  const observer = new ResizeObserver(() => {
    heights.set(slug, dock.getBoundingClientRect().height)
    publish()
  })
  observer.observe(dock)
  return () => {
    observer.disconnect()
    heights.delete(slug)
    publish()
  }
}

// A control that FLOATS above the window's bottom edge rather than docking on it: its band runs from its
// top down to the edge, gap included. It is `fixed`, so only its own size and the window's move it.
export function trackBottomFloat(key: string, el: HTMLElement): () => void {
  return trackBand(key, el, true)
}

/** The bottom row of a surface drawn OVER the page — its own, so no cover hides it. Measured like a float. */
export function trackLayerEdge(key: string, el: HTMLElement): () => void {
  return trackBand(key, el, false)
}

function trackBand(key: string, el: HTMLElement, coverable: boolean): () => void {
  if (coverable) floats.add(key)
  const measure = () => {
    heights.set(key, Math.max(0, document.documentElement.clientHeight - el.getBoundingClientRect().top))
    publish()
  }
  const observer = new ResizeObserver(measure)
  observer.observe(el)
  window.addEventListener("resize", measure)
  return () => {
    observer.disconnect()
    window.removeEventListener("resize", measure)
    heights.delete(key)
    floats.delete(key)
    publish()
  }
}

/** A layer over the whole board, which hides every bottom float while it is up. Returns its removal. */
export function coverBottomFloats(key: string): () => void {
  covers.add(key)
  publish()
  coverListeners.notify()
  return () => {
    covers.delete(key)
    publish()
    coverListeners.notify()
  }
}

/** Whether a layer over the whole page hides what sits on its bottom edge, for `useSyncExternalStore`. */
export function bottomCovered(): boolean {
  return covers.size > 0
}
export const subscribeBottomCovered = coverListeners.subscribe
