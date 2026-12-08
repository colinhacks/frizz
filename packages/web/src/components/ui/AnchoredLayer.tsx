import { useCallback, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from "react"
import { createPortal } from "react-dom"
import { RemoveScroll } from "react-remove-scroll"
import { Z_POPOVER } from "../../lib/layers.ts"
import { panelWidthOn } from "../../lib/overlaySurface.ts"

// A PANEL PLACED BY HAND off the element it is rendered inside, and PORTALED to <body> — for what the
// Radix primitives do not fit: a typeahead the textarea keeps driving (Composer's skills menu), a panel
// whose arrow geometry is measured (RestartFrizzButton). Rule 2 of lib/layers.ts: anything that hangs off
// a trigger and can leave its box is portaled, because in the tree its z ranks only inside the nearest
// stacking context — and both sidebars, every card footer and every drawer are one.
//
// THE ANCHOR IS THE PARENT OF A HIDDEN MARKER this renders in place, not a ref the caller passes: React
// attaches a child's ref before its parent's layout effect runs, but a PARENT's ref only after its
// children's effects, so a panel that mounted together with its anchor read a null ref and never drew
// (the update-failure fixture, 2026-10-30). The marker is `display: none`, so it takes no flex slot and
// no gap; it does count as a child for `:last-child`-keyed utilities (`space-y-*`), so render this
// before a sibling rather than last in such a parent.
//
// RE-MEASURED AFTER EVERY COMMIT (the first one has no panel to take the size of) and on every scroll,
// resize and visual-viewport change, so a panel that stays up tracks its anchor, the phone's keyboard
// included. An unchanged reading keeps the same state, so it settles in one extra pass, before paint.
//
// A portaled panel no longer sits inside its surface, so it outranks anything opened after it: it has
// to CLOSE when its moment passes (focus leaves, the pointer leaves), as a Radix popover does.
//
// It takes the pointer OUTRIGHT (`pointer-events: auto`). Opened from inside a modal Radix layer — a
// drawer's composer on the phone — it is outside that layer's DOM, and a modal layer makes <body>
// click-through, so an inherited `none` sent a tap on a row to the transcript underneath. Radix still
// counts a press here as inside the drawer, since it follows the React tree, not the DOM; its focus
// trap follows the DOM, so a panel that must hold focus (an input) is a Radix popover instead.
//
// IT TAKES THE SCROLL LOCK while one is held. A phone's full-screen surfaces (the new-thread page, a
// drawer) are modal, and their react-remove-scroll lock cancels every touchmove and wheel outside the
// lock's own element: a portaled panel is outside it, so the `/` menu's list could not be scrolled at all
// on a phone (every touchmove cancelled, measured 2026-12-06). Holding a lock of its own while it is up,
// it becomes the deciding one, which lets the panel scroll and still stops the page behind it. With no
// lock held (a desktop pane), or an anchor outside every dialog, the panel takes none.
// The surface it opens from is a SHARD of that lock, so what scrolled in the surface still does — a long
// draft in the phone's prompt, with the `/` menu up over it (review on colinhacks/frizz#251).

export type AnchorRect = { left: number; top: number; right: number; bottom: number; width: number; height: number }
export type LayerSize = { width: number; height: number }
export type Viewport = { width: number; height: number }
/** Where the layer goes, as `position: fixed` style, from its anchor, its own size and the viewport. */
export type Placement = (anchor: AnchorRect, size: LayerSize, viewport: Viewport) => CSSProperties

type Reading = { anchor: AnchorRect; size: LayerSize; viewport: Viewport }

function sameReading(a: Reading, b: Reading): boolean {
  return (
    a.anchor.left === b.anchor.left && a.anchor.top === b.anchor.top && a.anchor.width === b.anchor.width && a.anchor.height === b.anchor.height &&
    a.size.width === b.size.width && a.size.height === b.size.height &&
    a.viewport.width === b.viewport.width && a.viewport.height === b.viewport.height
  )
}

export function AnchoredLayer({
  place,
  children,
  zClass = Z_POPOVER,
}: {
  place: Placement
  children: ReactNode
  /** A layer from lib/layers.ts; the popover layer unless the panel opens from somewhere higher. */
  zClass?: string
}) {
  const marker = useRef<HTMLSpanElement>(null)
  const layer = useRef<HTMLDivElement>(null)
  const [reading, setReading] = useState<Reading | null>(null)
  const measure = useCallback(() => {
    const anchor = marker.current?.parentElement?.getBoundingClientRect()
    if (!anchor) return
    const next: Reading = {
      anchor: { left: anchor.left, top: anchor.top, right: anchor.right, bottom: anchor.bottom, width: anchor.width, height: anchor.height },
      size: { width: layer.current?.offsetWidth ?? 0, height: layer.current?.offsetHeight ?? 0 },
      viewport: { width: document.documentElement.clientWidth, height: document.documentElement.clientHeight },
    }
    setReading((was) => (was && sameReading(was, next) ? was : next))
  }, [])
  useLayoutEffect(measure)
  useLayoutEffect(() => {
    const visual = window.visualViewport
    window.addEventListener("resize", measure)
    window.addEventListener("scroll", measure, true)
    visual?.addEventListener("resize", measure)
    visual?.addEventListener("scroll", measure)
    return () => {
      window.removeEventListener("resize", measure)
      window.removeEventListener("scroll", measure, true)
      visual?.removeEventListener("resize", measure)
      visual?.removeEventListener("scroll", measure)
    }
  }, [measure])
  return (
    <>
      <span ref={marker} hidden />
      {reading &&
        createPortal(
          <div ref={layer} className={`pointer-events-auto fixed ${zClass}`} style={place(reading.anchor, reading.size, reading.viewport)}>
            <PortaledScrollLock from={marker.current}>{children}</PortaledScrollLock>
          </div>,
          document.body,
        )}
    </>
  )
}

/**
 * The scroll lock a panel PORTALED out of a modal surface takes while that surface holds one (see IT TAKES
 * THE SCROLL LOCK above), with the surface as its shard. `from` is any element inside the surface the panel
 * opens from: its anchor, or the marker above. Also for a Radix popover's content (AsideAnswer), which is
 * portaled the same way and meets the same lock: wrap what scrolls, and it renders a plain div that takes
 * `className`.
 */
export function PortaledScrollLock({ from, className, children }: { from: HTMLElement | null; className?: string; children: ReactNode }) {
  // react-remove-scroll marks <body> while any lock is held, the surface's included.
  const [underLock] = useState(() => typeof document !== "undefined" && document.body.hasAttribute("data-scroll-locked"))
  const shards = dialogShards(from)
  // EVERY PORTALED PANEL ALREADY UP IS A SHARD TOO. Only the newest lock decides, so a panel opened over
  // another one from the same surface froze the one under it: the `/` menu, typed with an aside's answer up,
  // cancelled every touchmove on that answer (review on colinhacks/frizz#264). The newest lock is always
  // drawn after the ones under it, so reading them as it renders finds them all, and react-remove-scroll
  // reads its shards again on every touch.
  if (shards.length) shards.push(...document.querySelectorAll<HTMLElement>(`[${PORTALED_LOCK_ATTR}]`))
  return (
    <RemoveScroll enabled={underLock && shards.length > 0} shards={shards} removeScrollBar={false} allowPinchZoom className={className} {...{ [PORTALED_LOCK_ATTR]: "" }}>
      {children}
    </RemoveScroll>
  )
}
const PORTALED_LOCK_ATTR = "data-portaled-scroll-lock"

// The modal surface a panel opens from: the dialog around its anchor. A panel whose anchor sits OUTSIDE
// every dialog (the update card at the rail's foot, beside an open drawer) takes no lock: the lock held is
// some dialog's, which its anchor was never part of, and a lock of the panel's own that shards only the
// anchor would stop that dialog scrolling for as long as the card stays up.
function dialogOf(marker: HTMLElement | null): HTMLElement | null {
  return marker?.closest<HTMLElement>("[role='dialog']") ?? null
}
function dialogShards(marker: HTMLElement | null): HTMLElement[] {
  const dialog = dialogOf(marker)
  return dialog ? [dialog] : []
}

// A row is a name and a one-line description, which truncates, so the menu reads at any of these. The
// floor keeps a phone's box close to its whole width, where a share of it would be all name.
const TYPEAHEAD_WIDEST_PX = 560
const TYPEAHEAD_NARROWEST_PX = 340

/**
 * The typeahead's placement: from the anchor's left edge, a share of its width (lib/overlaySurface.ts),
 * `gap` px ABOVE it, and below it instead only when the room above runs out and there is more below — a
 * composer near the top of the window (a short queue card scrolled up, the phone's composer page) would
 * otherwise open its menu off the screen.
 */
export function aboveAnchor(gap: number, margin = 8): Placement {
  return (anchor, size, viewport) => {
    const above = anchor.top - gap - margin
    const below = viewport.height - anchor.bottom - gap - margin
    const top = size.height <= above || above >= below ? anchor.top - gap - size.height : anchor.bottom + gap
    return { left: anchor.left, top, width: panelWidthOn(anchor.width, TYPEAHEAD_WIDEST_PX, TYPEAHEAD_NARROWEST_PX) }
  }
}

/**
 * The typeahead's placement on a page whose text runs down from the top (the phone's new-thread page):
 * `gap` px BELOW the anchor, under the line being typed, and above it only when the room below runs out
 * and there is more above. Opening above there covered the lines already written, and the header.
 */
export function belowAnchor(gap: number, margin = 8): Placement {
  return (anchor, size, viewport) => {
    const above = anchor.top - gap - margin
    const below = viewport.height - anchor.bottom - gap - margin
    const top = size.height <= below || below >= above ? anchor.bottom + gap : anchor.top - gap - size.height
    return { left: anchor.left, top, width: panelWidthOn(anchor.width, TYPEAHEAD_WIDEST_PX, TYPEAHEAD_NARROWEST_PX) }
  }
}
