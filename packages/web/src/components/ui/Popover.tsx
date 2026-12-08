import * as RadixPopover from "@radix-ui/react-popover"
import { createContext, useCallback, useContext, useState, type ComponentProps, type ReactNode, type Ref, type RefObject } from "react"
import { OPAQUE_SURFACE_BASE, OVERLAY_Z_CLASS } from "../../lib/overlaySurface.ts"
import { PortaledScrollLock } from "./PortaledScrollLock.tsx"

// Thin styled wrappers over Radix Popover — the battle-tested primitive for click-to-open anchored
// panels (quota breakdown, the token-help panel). Replaces the app's hand-rolled panels that mispainted
// as transparent (opacity-0 enter frames) and stacked too low (z-10/z-50, hidden under the sidebar and
// the composer). Every panel here is OPAQUE from its first frame and portals to <body> at OVERLAY_Z
// (z-[250]) — above the sidebar/board rail, the selector surface, and modal dialogs, below only the
// restart scrim. Anchored, not modal: the app stays visible + interactive to assistive tech while open.
export function Popover({ modal = false, ...props }: ComponentProps<typeof RadixPopover.Root>) {
  const [origin] = useState<Origin>(() => ({ anchor: null, virtual: null, trigger: null, modal }))
  origin.modal = modal
  return (
    <OriginContext value={origin}>
      <RadixPopover.Root modal={modal} {...props} />
    </OriginContext>
  )
}

// WHERE A PANEL OPENS FROM: its anchor, else its trigger, read by PopoverContent's scroll lock
// (ui/PortaledScrollLock) to find the modal surface it was portaled out of. A virtual anchor (a range of
// the transcript, a line of counts) names its element as floating-ui's `contextElement`. A modal popover
// holds a lock of its own, from Radix, so it takes none here.
type Measurable = { getBoundingClientRect(): DOMRect; contextElement?: Element }
type Origin = { anchor: HTMLElement | null; virtual: RefObject<Measurable | null> | null; trigger: HTMLElement | null; modal: boolean }
const OriginContext = createContext<Origin | null>(null)

function originElement(origin: Origin | null): HTMLElement | null {
  if (!origin || origin.modal) return null
  const virtual = origin.virtual?.current
  const element = virtual instanceof HTMLElement ? virtual : virtual?.contextElement
  return origin.anchor ?? (element instanceof HTMLElement ? element : null) ?? origin.trigger
}

function useOriginRef<T extends HTMLElement>(ref: Ref<T> | undefined, slot: "anchor" | "trigger"): (element: T | null) => void {
  const origin = useContext(OriginContext)
  return useCallback((element: T | null) => {
    if (origin) origin[slot] = element
    if (typeof ref === "function") ref(element)
    else if (ref) ref.current = element
  }, [origin, ref, slot])
}

// The margin every panel keeps from the edge of whatever it collides with (the viewport, unless a caller
// names a boundary). Exported for a caller that sets its own per-side padding and keeps this on the rest.
export const POPOVER_COLLISION_PADDING = 12

export function PopoverTrigger({ ref, ...props }: ComponentProps<typeof RadixPopover.Trigger>) {
  return <RadixPopover.Trigger ref={useOriginRef(ref, "trigger")} {...props} />
}

export function PopoverAnchor({ ref, virtualRef, ...props }: ComponentProps<typeof RadixPopover.Anchor>) {
  const origin = useContext(OriginContext)
  if (origin) origin.virtual = virtualRef ?? null
  return <RadixPopover.Anchor ref={useOriginRef(ref, "anchor")} virtualRef={virtualRef} {...props} />
}

export function PopoverContent({
  children,
  side = "top",
  align = "center",
  sideOffset = 6,
  className = "",
  ref,
  ...rest
}: {
  children: ReactNode
  side?: "top" | "right" | "bottom" | "left"
  align?: "start" | "center" | "end"
  sideOffset?: number
  className?: string
} & Omit<ComponentProps<typeof RadixPopover.Content>, "side" | "align" | "sideOffset" | "className">) {
  const origin = useContext(OriginContext)
  return (
    <RadixPopover.Portal>
      {/* Portaled out of the surface it opens from, so it takes that surface's scroll lock while it is up
          (ui/PortaledScrollLock): an answer, a list or a card longer than the panel scrolls on a phone. */}
      <PortaledScrollLock from={() => originElement(origin)} forward childRef={ref}>
        <RadixPopover.Content
          side={side}
          align={align}
          sideOffset={sideOffset}
          // Flip/shift to stay on-screen; keep a margin from the viewport edge so a panel opened off a
          // trigger low in the sidebar never clips under the composer or off the bottom.
          avoidCollisions
          collisionPadding={POPOVER_COLLISION_PADDING}
          // Escape closes ONLY this popover — stop it bubbling to App's window-level Esc handler, which
          // would otherwise ALSO unwind the overlay under it (e.g. close the whole Settings drawer when
          // dismissing the token-help popover). Radix still closes the layer (we don't preventDefault).
          onEscapeKeyDown={(e) => e.stopPropagation()}
          // OPAQUE surface (bg-elevated, opacity-100) + EXACTLY ONE z utility (OVERLAY_Z) so the panel is
          // never see-through and never hides behind the sidebar/composer — and no z-index collision.
          className={`${OPAQUE_SURFACE_BASE} ${OVERLAY_Z_CLASS} rounded-lg outline-none ${className}`}
          {...rest}
        >
          {children}
        </RadixPopover.Content>
      </PortaledScrollLock>
    </RadixPopover.Portal>
  )
}
