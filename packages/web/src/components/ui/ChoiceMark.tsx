import { Check } from "lucide-react"
import type { CSSProperties } from "react"

/**
 * The radio (single) or checkbox (multi) at the head of a pick-one or pick-several row: the question card's
 * options (RegisteredAnswerSheet) and the phone model sheet's effort levels. A dashed ring is the question
 * card's free-text row. Placement is the caller's: a 20px box, its ink centered in it.
 *
 * The dot and the check are out of flow, so the mark's baseline is always its box's bottom: as a flex
 * child the dot lent the ring ITS baseline, and a checked ring placed by onCapBand sat 5px below an
 * unchecked one (2026-12-01).
 */
export function ChoiceMark({ multi = false, on, dashed = false, className = "", style }: {
  multi?: boolean
  on: boolean
  dashed?: boolean
  className?: string
  style?: CSSProperties
}) {
  const shape = multi ? "rounded-[5px]" : "rounded-full"
  return (
    <span
      aria-hidden
      style={style}
      className={`relative flex size-5 shrink-0 border-[1.5px] ${shape} ${dashed ? "border-dashed" : ""} ${
        on ? (multi ? "border-fg bg-fg text-bg" : "border-fg") : "border-border-strong"
      } ${className}`}
    >
      {on && (multi ? <Check size={14} strokeWidth={3} className="absolute inset-0 m-auto" /> : <span className="absolute inset-0 m-auto size-2.5 rounded-full bg-fg" />)}
    </span>
  )
}
