import { Check } from "lucide-react"

/**
 * The shared rounded-rect checkbox, drawn inside a row that is itself the control (the row carries the role
 * and the click): the 15px rounded-[4px] box family of Sidebar's StatusBox. Checked fills with `fg` (the
 * app's primary-action color, e.g. "Send answers") under a dark check; unchecked is a quiet muted outline that
 * brightens when its row, a `group`, is hovered or highlighted. Deliberately NOT the accent: yellow is reserved
 * for the "needs you" rail signal, not selection. The GitHub picker's rows and the label menus draw it.
 */
export function Checkbox({ checked, className = "" }: { checked: boolean; className?: string }) {
  return (
    <span
      aria-hidden
      className={`inline-flex h-[15px] w-[15px] shrink-0 items-center justify-center rounded-[4px] border transition-colors ${
        checked ? "border-fg bg-fg" : "border-muted/45 group-hover:border-muted/80 group-data-[highlighted]:border-muted/80"
      } ${className}`}
    >
      {checked && <Check size={11} strokeWidth={3} className="text-bg" />}
    </span>
  )
}
