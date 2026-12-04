import { loadMoreDone } from "../lib/doneHistory.ts"

// THE DONE ROWS NOT READ YET, drawn alike on every Done list: the rail's band, the phone's Done tab and
// `/status/archived`. A board read holds only the newest Done threads (lib/doneHistory.ts), so past the
// last row read each list draws a quiet bar where a title will be, and the rows land in its place. One
// bar for all three, so the phone and the desktop show the same thing while a page is on its way, and no
// line of text narrates it.
export function DonePlaceholderBar() {
  return <span aria-hidden data-done-placeholder-bar className="h-[9px] w-3/5 rounded-full bg-fg/[0.06]" />
}

/** A page of older Done threads failed to load: the one line every Done list offers in its place. */
export function DoneReadFailed({ className }: { className?: string }) {
  return (
    <button type="button" data-done-read-failed className={`text-muted hover:text-fg active:text-fg ${className ?? ""}`} onClick={() => loadMoreDone()}>
      Couldn’t load older threads. Try again
    </button>
  )
}
