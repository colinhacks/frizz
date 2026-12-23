import * as RadixMenu from "@radix-ui/react-dropdown-menu"
import type { ComponentProps, ReactNode } from "react"
import { OPAQUE_PORTAL_SURFACE_CLASS } from "../../lib/overlaySurface.ts"

// Thin styled wrappers over Radix DropdownMenu so call sites read declaratively. The popover
// matches the Select: elevated bg, soft shadow, padded rounded items. These are anchored popovers,
// not modal dialogs: keep the surrounding app visible to assistive technology and pointer-capable
// while the menu is open. Radix defaults DropdownMenu to modal, which otherwise aria-hides #root and
// disables body pointer events even though no visual overlay is rendered.
export function Menu({ modal = false, ...props }: ComponentProps<typeof RadixMenu.Root>) {
  return <RadixMenu.Root modal={modal} {...props} />
}
export const MenuTrigger = RadixMenu.Trigger

export function MenuContent({
  children,
  align = "end",
  sideOffset = 6,
  alignOffset,
}: {
  children: ReactNode
  align?: "start" | "center" | "end"
  sideOffset?: number
  /** Along the trigger's edge, from the end `align` names. */
  alignOffset?: number
}) {
  return (
    <RadixMenu.Portal>
      <RadixMenu.Content
        align={align}
        sideOffset={sideOffset}
        alignOffset={alignOffset}
        className={`${OPAQUE_PORTAL_SURFACE_CLASS} min-w-[184px] overflow-hidden rounded-lg p-1`}
      >
        {children}
      </RadixMenu.Content>
    </RadixMenu.Portal>
  )
}

/** A row's icon slot, for a row that draws its icon inside its own hover target (SnoozeMenu.tsx ParkRow)
 *  as well as for MenuItem itself.
 *
 *  Lifted half a pixel onto the label's cap band: `items-center` centers the icon's BOX, and a 13px
 *  lucide glyph beside 12px sans text read 0.42–0.75px low (Pencil, Trash2, RotateCcw, ImagePlus,
 *  AlarmClock, AlarmClockOff; dark and light, 2026-11-30). Lifted, every one is within 0.25px. */
export function MenuItemIcon({ children }: { children: ReactNode }) {
  return <span className="flex w-3.5 shrink-0 -translate-y-[0.5px] items-center justify-center">{children}</span>
}

export function MenuItem({
  children,
  onSelect,
  icon,
  danger,
  disabled,
}: {
  children: ReactNode
  onSelect: () => void
  icon?: ReactNode
  danger?: boolean
  /** Grayed out, skipped by the keyboard, and inert to a click — Radix's own disabled item. */
  disabled?: boolean
}) {
  return (
    <RadixMenu.Item
      onSelect={onSelect}
      disabled={disabled}
      className={`flex cursor-pointer select-none items-center gap-2 rounded-md px-2.5 py-1.5 text-[12px] outline-none transition-colors data-[highlighted]:bg-panel-2 data-[disabled]:cursor-default data-[disabled]:opacity-45 ${
        danger
          ? "text-danger data-[highlighted]:text-danger-soft"
          : "text-muted data-[highlighted]:text-fg"
      }`}
    >
      {icon && <MenuItemIcon>{icon}</MenuItemIcon>}
      {children}
    </RadixMenu.Item>
  )
}

export function MenuSeparator() {
  return <RadixMenu.Separator className="my-1 h-px bg-border" />
}
