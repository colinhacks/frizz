import type { ReactNode } from "react"
import { createPortal } from "react-dom"

// THE LAYERS ABOVE EVERY MODAL, DRAWN OUTSIDE THE PAGE: the toast and the restart scrim (lib/layers.ts,
// `toast` and `restart`). Their z only ranks inside the nearest stacking context, and the page's root can
// become one: the phone's Settings sheet recedes the page by scaling `#root` (lib/settingsSheetMotion),
// and a transformed `#root` holds everything inside it under the sheet, which Radix portals to <body>.
// An update started from the sheet then read "Updating…" with no progress, while the restart card with
// its download sat under the sheet, shrunk with the page; a toast fired there went under it too
// (2026-12-03). Portaled to <body>, they rank against the sheet and every other layer by their z alone.
//
// Not a member of Radix's layer stack, and neither needs to be: a toast is click-through but for its own
// button, and the restart scrim makes its own block (RestartOverlay.tsx: the page inert beneath it, its own
// key guard, `pointer-events-auto` over a click-through <body>).
//
// With no document (a server render, as RestartOverlay.test.ts reads the markup) there is no page to
// escape, so it renders in place.
export function TopLayer({ children }: { children: ReactNode }) {
  if (typeof document === "undefined") return <>{children}</>
  return createPortal(children, document.body)
}
