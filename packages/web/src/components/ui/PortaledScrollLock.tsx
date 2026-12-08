import { isValidElement, useCallback, useState, type ReactElement, type ReactNode, type Ref } from "react"
import { RemoveScroll } from "react-remove-scroll"

// THE SCROLL LOCK A PORTALED PANEL TAKES while a modal surface holds one. A phone's full-screen surfaces
// (the new-thread page, a thread's drawer) are modal Radix dialogs, and a Radix dialog's react-remove-scroll
// lock sits on its OVERLAY, with the dialog's content as its one shard: it cancels every touchmove and wheel
// outside that content. A panel portaled to <body> is outside it, so the `/` menu's list (ui/AnchoredLayer,
// measured 2026-12-06) and an aside's answer (AsideAnswer, colinhacks/frizz#264) could not be scrolled at
// all on a phone, and nor could any other popover with more in it than it shows. Holding a lock of its own
// while it is up, the panel becomes the deciding one, which lets the panel scroll and still stops the page
// behind it. Every Radix popover takes it in ui/Popover's PopoverContent, and every hand-placed panel in
// ui/AnchoredLayer, so no panel has to remember it.
//
// The surface it opens from is a SHARD of that lock, so what scrolled in the surface still does: a long
// draft in the phone's prompt with the `/` menu up over it (review on colinhacks/frizz#251), the transcript
// behind an aside's answer.
//
// With no lock held (a desktop pane), or an origin outside every dialog, the panel takes none: the update
// card at the rail's foot, beside an open drawer, opens from no dialog, and a lock of its own that shards
// nothing of the drawer would stop the drawer scrolling for as long as the card stays up.
//
// EVERY PORTALED PANEL ALREADY UP IS A SHARD TOO. Only the newest lock decides, so a panel opened over
// another from the same surface froze the one under it: the `/` menu, typed with an aside's answer up,
// cancelled every touchmove on that answer (Lubos, on colinhacks/frizz#264).
//
// All of these are read ONCE, when the panel mounts: `from` names any element inside the surface the panel opens
// from (its anchor, its trigger, a marker beside them), and is called then rather than at the caller's
// render, because a panel that mounts with its surface reads its anchor's ref before React has set it.

const LOCK_ATTR = "data-portaled-scroll-lock"

/** The modal surface an element sits in: the dialog around it. */
function dialogOf(element: HTMLElement | null): HTMLElement | null {
  return element?.closest<HTMLElement>("[role='dialog']") ?? null
}

export function PortaledScrollLock({ from, forward = false, ref, childRef, children }: {
  /** Any element inside the surface the panel opens from, read once when the panel mounts. */
  from: () => HTMLElement | null
  /** Lend the lock's handlers and ref to the one child instead of wrapping it in a div. */
  forward?: boolean
  /** A ref handed to the lock as if to its child: Radix's Portal hands its Presence's this way. */
  ref?: Ref<HTMLDivElement>
  /** The child's own ref, which `forward` would otherwise replace. */
  childRef?: Ref<HTMLDivElement>
  children: ReactNode
}): ReactElement {
  const element = useCallback((node: HTMLElement | null) => {
    for (const target of [ref, childRef]) {
      if (typeof target === "function") target(node as HTMLDivElement | null)
      else if (target) target.current = node as HTMLDivElement | null
    }
  }, [ref, childRef])
  // react-remove-scroll marks <body> while any lock is held, the surface's included.
  const [shards] = useState(() => {
    const surface = typeof document !== "undefined" && document.body.hasAttribute("data-scroll-locked") ? dialogOf(from()) : null
    return surface ? [surface, ...document.querySelectorAll<HTMLElement>(`[${LOCK_ATTR}]`)] : []
  })
  const lock = { ref: element, enabled: shards.length > 0, shards, removeScrollBar: false, allowPinchZoom: true, [LOCK_ATTR]: "" }
  return forward && isValidElement(children)
    ? <RemoveScroll {...lock} forwardProps>{children}</RemoveScroll>
    : <RemoveScroll {...lock}>{children}</RemoveScroll>
}
