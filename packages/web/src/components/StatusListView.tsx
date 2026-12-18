import { memo, useEffect, useMemo, useRef } from "react"
import type { FrizzStatus, ThreadView } from "@frizz/shared"
import { doneBandThread } from "@frizz/shared"
import { pushDrawer } from "../store.ts"
import { useBoardThreads, asThreads } from "../hooks.ts"
import { sortThreads, displayTitle, orderDone } from "../groups.ts"
import { loadMoreDone, useDoneList, useDoneTotal } from "../lib/doneHistory.ts"
import { DonePlaceholderBar, DoneReadFailed } from "./DonePlaceholder.tsx"
import { Bone, PROJECT_LOADER_LABEL, useSkeletonReveal } from "./Skeleton.tsx"
import { AppLink, threadLinkHref } from "./AppLink.tsx"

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

/** A list's name, from the address. An own key only: `/status/__proto__` must read as its own text, not
 *  hand React the object every record inherits. */
function statusLabel(status: string): string {
  return Object.hasOwn(STATUS_LABEL, status) ? STATUS_LABEL[status]! : status
}

// Workpane view for a status-count nav row: the full thread list in that frizz status ("archived"
// is the UI-level pseudo-status: the Done band, the threads marked done).
//
// THE BOARD HOLDS ONLY THE NEWEST DONE THREADS (lib/doneHistory.ts), so the "archived" list is the Done
// band as the rail draws it: its rows down to where the board's window stopped, in the band's order
// (newest marked done first), the server's true count in the header, and the next page read as the list
// nears its end. Every other status is a legacy frontmatter status, which only open threads carry.
//
// A FRONTMATTER STATUS LIST LEAVES DONE SESSIONS OUT. A session row's `status` is a placeholder the server
// fills with "active" (board.ts: required by the schema, unused for sessions), so every session matched
// `/status/active`, Done ones included. The board now holds only its newest Done threads, so that list
// would have shown whichever of them happened to be loaded, and grown as the Done list paged (Pullfrog on
// #224). An archived session is the Done list's (`/status/archived` above); here it is never a member,
// so what the list holds is every open thread and every legacy row, all of which the board always has.
export function frontmatterStatusRows(threads: readonly ThreadView[], status: string): ThreadView[] {
  return sortThreads(asThreads(threads)).filter((t) => t.status === (status as FrizzStatus) && !(t.kind === "session" && t.state === "archived"))
}

/** The list's header bar and each row's box, shared with its placeholder (StatusListSkeleton). */
/** A status list's header row, which the phone's Questions page wears too while its tab is off (MobileBoard). */
export const STATUS_LIST_HEADER_CLASS = "shrink-0 flex items-center gap-2 px-4 h-10 border-b border-border"
const HEADER_CLASS = STATUS_LIST_HEADER_CLASS
const ROW_CLASS = "w-full text-left px-4 py-2"

export function StatusListView({ status }: { status: string }) {
  // Untracked snapshots (hooks.ts § The board's threads, read without tracking): both lists walk every thread.
  const held = useBoardThreads()
  const doneBand = useMemo(() => (status === "archived" ? orderDone(held.filter(doneBandThread)) : []), [status, held])
  const done = useDoneList(doneBand, held)
  const doneTotal = useDoneTotal(doneBand.length, held)
  const statusRows = useMemo(() => (status === "archived" ? [] : frontmatterStatusRows(held, status)), [status, held])
  const threads = status === "archived" ? done.rows : statusRows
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
      <header className={HEADER_CLASS}>
        <span className="font-medium">{statusLabel(status)}</span>
        <span className="text-[11px] text-muted tabular-nums">{count}</span>
      </header>
      {/* Keyed on the status: Back and Forward move between status lists without remounting this view. */}
      <div key={status} ref={scroller} data-status-list={status} className="flex-1 min-h-0 overflow-y-auto py-1.5">
        {threads.length === 0 && !paging && <p className="px-4 py-6 text-sm text-muted">No threads.</p>}
        {threads.map((t) => <StatusListRow key={t.id} t={t} />)}
        {paging ? (
          <div ref={foot} data-status-list-more aria-busy={done.loading || undefined}>
            {done.failed ? (
              <div className="px-4 py-2 text-[12px]">
                <DoneReadFailed />
              </div>
            ) : (
              Array.from({ length: 3 }, (_, i) => (
                // The row's padding and its title's line (above), so the placeholders keep the rows' pitch.
                <div key={i} data-done-placeholder className="px-4 py-2 leading-snug">
                  <DonePlaceholderBar />
                </div>
              ))
            )}
          </div>
        ) : null}
      </div>
    </>
  )
}

/**
 * One row of a status list. Memoized on its thread, which a board delta keeps as the same object unless it
 * touched it (store.ts threadsWithDelta): the list re-renders on every delta, since it is cut from every
 * thread, and drew every row again with it until 2026-12-18.
 */
const StatusListRow = memo(function StatusListRow({ t }: { t: ThreadView }) {
  return (
    <AppLink
      data-status-list-row={t.id}
      className={`${ROW_CLASS} block hover:bg-panel-2/60`}
      href={threadLinkHref(t.id)}
      onNavigate={() => pushDrawer("thread", t.id)}
    >
      <div className="leading-snug">{displayTitle(t)}</div>
      {t.statusText && <div className="text-[11px] text-muted mt-0.5">{t.statusText}</div>}
    </AppLink>
  )
})

/** The placeholder rows' title widths. */
const SKELETON_TITLES = ["58%", "44%", "63%", "51%", "47%", "60%", "39%", "55%"]

/**
 * A status list before the board (App.tsx), for a link straight to one: the header with the list's name,
 * which the address already gives, and the rows' titles as placeholders on the rows' own padding and line,
 * fading out down the panel. The count waits for the board.
 */
export function StatusListSkeleton({ status }: { status: string }) {
  const reveal = useSkeletonReveal(PROJECT_LOADER_LABEL)
  return (
    <>
      <header className={HEADER_CLASS}>
        <span className="font-medium">{statusLabel(status)}</span>
        <span className="skeleton-reveal flex h-[1lh] items-center text-[11px]" style={reveal}><Bone className="h-2 w-3.5 rounded-full" /></span>
      </header>
      {/* overflow-y-auto for the list's reserved scrollbar gutter (styles.css), so the rows are as wide as its. */}
      <div role="status" aria-label={PROJECT_LOADER_LABEL} data-status-list-skeleton data-scroll-view="one" className="skeleton-reveal overflow-y-auto py-1.5 [mask-image:linear-gradient(to_bottom,black_55%,transparent)]" style={reveal}>
        {SKELETON_TITLES.map((width, i) => (
          <div key={i} className={ROW_CLASS}>
            <div className="flex h-[1lh] items-center leading-snug"><Bone className="h-2.5 rounded-full" style={{ width }} /></div>
          </div>
        ))}
      </div>
    </>
  )
}
