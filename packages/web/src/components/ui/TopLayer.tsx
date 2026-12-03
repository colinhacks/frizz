import type { ReactNode } from "react"
import { createPortal } from "react-dom"

// A NOTICE ABOVE EVERY LAYER, DRAWN OUTSIDE THE PAGE: the toast and the stalled-restart notice. Like every
// layer above the page's chrome it must leave `#root` (lib/layers.ts rule 2): the page's root can become a
// stacking context, since the phone's Settings sheet recedes the page by pinning and scaling `#root`
// (lib/settingsSheetMotion), and then everything inside it ranks under the sheet, which Radix portals to
// <body>. A toast fired with the sheet up went under it, and a tap on its button landed on the setting
// beneath (2026-12-03).
//
// Portaled by hand rather than through Radix, on purpose (rule 4's one exception): a notice blocks nothing
// and takes no focus, and joining Radix's layer stack as a modal layer would do both, making whatever is
// open under it inert. A toast is click-through but for its own buttons, which take the pointer
// themselves (`pointer-events-auto`) over a <body> a modal Radix layer has made click-through; and its
// live region is never hidden from a screen reader, since Radix's `hideOthers` spares `aria-live`.
// Anything that BLOCKS is a ModalSurface instead, as the restart scrim is while it holds the page.
//
// With no document (a server render, as RestartOverlay.test.ts reads the markup) there is no page to
// escape, so it renders in place.
export function TopLayer({ children }: { children: ReactNode }) {
  if (typeof document === "undefined") return <>{children}</>
  return createPortal(children, document.body)
}
