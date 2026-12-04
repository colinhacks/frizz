import type { CSSProperties } from "react"
import { ArrowUpRight } from "lucide-react"

// THE "OPENS ELSEWHERE" ARROW after a link that leaves Frizz: a repository on GitHub, a release's page, an
// account. One component, so every link out of Frizz is marked the same way; it was a class string copied by
// hand into each link until 2026-12-04 (GithubPickerModal's repository link, the GitHub row in Settings, the
// changelog's "View on GitHub", and the rail's project crumb before it was removed).
//
// Drawn at `size` em of the link's text, inside a row that is `items-baseline`:
// - `self-baseline` plus a lift of half the box less half a cap centers the ink on the text's capitals in any
//   font at any size, with nothing to re-measure (CLAUDE.md, the cap-band correction).
// - ArrowUpRight's ink is centered in its box, with 0.29 of the box empty on each side, so the box is pulled
//   in by that much and the row's `gap-1` is 4px of INK between the text and the arrow.
export function ExternalMark({ size = 1, className, style }: { size?: number; className?: string; style?: CSSProperties }) {
  const em = (n: number) => `${Number(n.toFixed(4))}em`
  return (
    <ArrowUpRight
      aria-hidden="true"
      data-external-mark=""
      className={`shrink-0 self-baseline ${className ?? ""}`}
      style={{ width: em(size), height: em(size), marginInline: em(-0.29 * size), translate: `0 calc(${em(size / 2)} - 0.5cap)`, ...style }}
    />
  )
}
