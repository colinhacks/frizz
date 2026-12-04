import { useEffect, useMemo, useRef } from "react"
import type { FrizzStatus } from "@frizz/shared"
import { doneBandThread } from "@frizz/shared"
import { pushDrawer } from "../store.ts"
import { useBoard, useBoardThreads, asThreads } from "../hooks.ts"
import { sortThreads, displayTitle, orderDone } from "../groups.ts"
import { loadMoreDone, useDoneList, useDoneTotal } from "../lib/doneHistory.ts"

const STATUS_LABEL: Record<string, string> = {
  planning: "Being designed",
  planned: "Roadmap",
  active: "Active",
  "needs-human": "Awaiting you",
  blocked: "Blocked",
  done: "Done",
  dismissed: "Dismissed",
  archived: "Done",
}

// Workpane view for a status-count nav row: the full thread list in that frizz status ("archived"
// is the UI-level pseudo-status: the Done band, the threads marked done).
//
// THE BOARD HOLDS ONLY THE NEWEST DONE THREADS (lib/doneHistory.ts), so the "archived" list is the Done
// band as the rail draws it: its rows down to where the board's window stopped, in the band's order
// (newest marked done first), the server's true count in the header, and the next page read as the list
// nears its end. Every other status is a legacy frontmatter status, which only open threads carry.
export function StatusListView({ status }: { status: string }) {
  const board = useBoard()
  const held = useBoardThreads()
  const doneBand = useMemo(() => (status === "archived" ? orderDone(held.filter(doneBandThread)) : []), [status, held])
  const done = useDoneList(doneBand)
  const doneTotal = useDoneTotal(doneBand.length, held)
  const threads =
    status === "archived"
      ? done.rows
      : sortThreads(asThreads(board?.threads ?? [])).filter((t) => t.status === (status as FrizzStatus))
  const count = status === "archived" ? doneTotal : threads.length
  const scroller = useRef<HTMLDivElement>(null)
  const foot = useRef<HTMLDivElement>(null)
  const paging = status === "archived" && done.more

  // Read the next page once the list's foot is within a screen of the visible bottom: asked on every
  // scroll and after every page lands, since a page that leaves the foot in reach must read another. The
  // visible bottom is the list box's or the window's, whichever is higher: on the desktop board the box
  // grows with its rows and the PAGE scrolls (measured 2026-12-04: a 10,587px box in a 900px window), so
  // its own bottom says nothing about what is on screen. Scrolls are caught on the way down from either.
  useEffect(() => {
    const el = scroller.current
    if (!paging || done.loading || done.failed || !el) return
    let frame = 0
    const check = () => {
      frame = 0
      const end = foot.current
      const visibleBottom = Math.min(el.getBoundingClientRect().bottom, window.innerHeight)
      if (end && end.getBoundingClientRect().top < visibleBottom + window.innerHeight) loadMoreDone()
    }
    const onScroll = () => {
      if (!frame) frame = requestAnimationFrame(check)
    }
    check()
    window.addEventListener("scroll", onScroll, { capture: true, passive: true })
    window.addEventListener("resize", onScroll)
    return () => {
      if (frame) cancelAnimationFrame(frame)
      window.removeEventListener("scroll", onScroll, { capture: true })
      window.removeEventListener("resize", onScroll)
    }
  }, [paging, done.loading, done.failed, threads.length])

  return (
    <>
      <header className="shrink-0 flex items-center gap-2 px-4 h-10 border-b border-border">
        <span className="font-medium">{STATUS_LABEL[status] ?? status}</span>
        <span className="text-[11px] text-muted tabular-nums">{count}</span>
      </header>
      {/* Keyed on the status: Back and Forward move between status lists without remounting this view. */}
      <div key={status} ref={scroller} data-status-list={status} className="flex-1 min-h-0 overflow-y-auto py-1.5">
        {threads.length === 0 && !paging && <p className="px-4 py-6 text-sm text-muted">No threads.</p>}
        {threads.map((t) => (
          <button
            key={t.id}
            data-status-list-row={t.id}
            className="w-full text-left px-4 py-2 hover:bg-panel-2/60"
            onClick={() => pushDrawer("thread", t.id)}
          >
            <div className="leading-snug">{displayTitle(t)}</div>
            {t.statusText && <div className="text-[11px] text-muted mt-0.5">{t.statusText}</div>}
          </button>
        ))}
        {paging ? (
          <div ref={foot} data-status-list-more className="px-4 py-2 text-[12px] text-muted">
            {done.failed ? (
              <button type="button" className="text-muted hover:text-fg" onClick={() => loadMoreDone()}>
                Couldn’t load older threads. Retry
              </button>
            ) : (
              <span aria-live="polite">{done.loading ? "Loading older threads…" : "\u00a0"}</span>
            )}
          </div>
        ) : null}
      </div>
    </>
  )
}
