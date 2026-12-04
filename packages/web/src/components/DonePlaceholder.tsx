import type { CSSProperties } from "react"
import { loadMoreDone } from "../lib/doneHistory.ts"

// THE DONE ROWS NOT READ YET, drawn alike on every Done list: the rail's band, the phone's Done tab and
// `/status/archived`. A board read holds only the newest Done threads (lib/doneHistory.ts), so past the
// last row read each list draws a quiet bar where a title will be, and the rows land in its place. One
// bar for all three, so the phone and the desktop show the same thing while a page is on its way, and no
// line of text narrates it.
//
// Each list draws the bar inside a line set in its title's own type (size, line height, padding), so the
// rows keep the real rows' pitch. In that line the bar is an inline block, whose bottom sits on the
// baseline; the nudge puts its middle half an ex above it, the middle of the line's lowercase letters,
// where the eye reads a title. The browser computes both, so it holds in any font, at any size.
export function DonePlaceholderBar({ width = "60%", height = 9 }: { width?: string; height?: number }) {
  return (
    <span
      aria-hidden
      data-done-placeholder-bar
      className="inline-block translate-y-[calc(var(--bar)/2_-_0.5ex)] rounded-full bg-fg/[0.06] align-baseline"
      style={{ width, height, "--bar": `${height}px` } as CSSProperties}
    />
  )
}

/** A page of older Done threads failed to load: the one line every Done list offers in its place. */
export function DoneReadFailed({ className }: { className?: string }) {
  return (
    <button type="button" data-done-read-failed className={`text-muted hover:text-fg active:text-fg ${className ?? ""}`} onClick={() => loadMoreDone()}>
      Couldn’t load older threads. Try again
    </button>
  )
}
