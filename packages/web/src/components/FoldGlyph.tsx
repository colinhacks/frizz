import { forwardRef } from "react"
import { ChevronsUpDown, type LucideProps } from "lucide-react"

// The glyph of a divider that stands for rows it opens into.
//
// The chevron paints only x 7-17 of its 24-unit box (3px of dead space each side at 12px), where the
// family's other glyphs fill theirs to within 1px, so on the divider's shared 4px gap its ink sat 7.6px
// from the label against the shell wake's 5.9px. The trim brings it to the family's distance; px, since
// the glyph's size is fixed at 12 (measured by geometry in sans, 2026-11-12).
export const FoldGlyph = forwardRef<SVGSVGElement, LucideProps>(({ className, ...props }, ref) => (
  <ChevronsUpDown ref={ref} {...props} className={`${className ?? ""} -mr-[1.5px]`} />
))
