import { useMemo } from "react"
import { useSnapshot } from "valtio"
import { MessagesSquare } from "lucide-react"
import { useBoardThreads } from "../hooks.ts"
import { store } from "../store.ts"
import { prefs } from "../lib/prefs.ts"
import { questionsHref, spaNavigate } from "../lib/router.ts"
import { openQuestionCount } from "../lib/questionsFeed.ts"
import { useIsMobile } from "../lib/mobile.ts"
import { AppLink } from "./AppLink.tsx"
import { FOCUSED_ROW } from "../lib/railControls.ts"
import { onCapBand } from "./ui/CheckRow.tsx"

// THE WAY INTO THE QUESTIONS VIEW (maintainer 2026-12-08, of six mockups: "A. A Questions row at the top of
// the sidebar list"). The rail's first row, above Pinned and the Queue: it opens every open question on the
// board in the pane (QuestionsFeed.tsx), the way a thread's row opens its thread, and it is marked the same
// way while the pane shows them. A link, so ⌘-click opens the feed in a tab of its own.
//
// It is drawn whether or not anything is open (AGENTS.md § Controls stay put): with no question it is grayed
// and still opens the feed, which says so. Not on a phone, which has no pane to show the feed in: a Threads |
// Questions switch atop its Queue flips to the view instead (MobileBoard.tsx), behind the same setting.
//
// OPT-IN, off by default (maintainer 2026-12-08: "make the questions row opt-in for now … I'm not sure if
// it's gonna be good or not"): Settings › Experiments › Questions view (lib/prefs.ts). Off, it draws
// nothing, rule included, so the list is what it was before the row existed.
//
// Its count is every open question the feed draws, faded ones included, so it can exceed the Queue's: a
// thread asking three questions is one Queue row and three here, and a question the human typed past stays
// owed without queuing its thread.
export function QuestionsRow({ followed }: { /** Something is drawn below, so a rule separates it. */ followed: boolean }) {
  const snap = useSnapshot(store)
  const threads = useBoardThreads()
  const count = useMemo(() => openQuestionCount(threads), [threads])
  const phone = useIsMobile()
  const enabled = useSnapshot(prefs).questionsRow
  if (phone || !enabled) return null
  const active = snap.paneQuestions && snap.paneSlug === null && snap.routeThreadSlug === null
  const none = count === 0
  return (
    <>
      {/* The row's shape is ThreadRow's (Sidebar.tsx): the same padding, status box, type and open-row wash,
          so it reads as the first entry of the list rather than a control above it. */}
      <div
        data-questions-row
        className={`group relative flex min-w-0 items-start rounded-md after:pointer-events-none after:absolute after:inset-0 after:bg-hover after:transition-opacity hover:after:opacity-100 ${FOCUSED_ROW} ${active ? "after:rounded-r-md after:opacity-100" : "after:rounded-md after:opacity-0"}`}
      >
        {active && <span aria-hidden="true" className="pointer-events-none absolute inset-y-0 left-0 w-[2px] bg-accent" />}
        <AppLink
          href={questionsHref()}
          onNavigate={() => spaNavigate(questionsHref())}
          aria-current={active ? "page" : undefined}
          data-arrow-nav="threads"
          className="flex min-w-0 flex-1 items-baseline gap-2 pb-1 pl-5 pr-1.5 pt-1 text-left outline-none"
        >
          {/* On the label's cap band by the browser's arithmetic (onCapBand), not a fitted nudge: centered in
              a 19px box like a thread row's status mark, it rode 0.88px high. MessagesSquare's ink is
              centered in its box, but the sans face's `1cap` at 13px is 9.86px against an H's 9.25px of ink,
              so on the computed band alone it still rode 0.31px high, the same at four row heights; the 0.31
              is passed as ink above center. MEASURED 2026-12-08 against an H (the label's Q has a tail), sans,
              dsf 2, dark and light. `mx-px` widens it to the rows' 16px status column. */}
          <MessagesSquare
            size={14}
            aria-hidden
            data-questions-row-icon
            style={onCapBand(14, 0.3125)}
            className={`mx-px shrink-0 ${none ? "text-muted-55" : "text-fg/80"}`}
          />
          <span className="flex min-w-0 flex-1 items-baseline gap-3">
            <span className={`min-w-0 flex-1 text-[13px] leading-[19px] ${none ? "text-muted-60" : "text-fg/90"}`}>Questions</span>
            {/* The rest-time column's type (Sidebar.tsx RestedAge), so the count stands in the column the
                rows below date themselves in. */}
            {!none && <span className="shrink-0 tabular-nums text-[10.5px] leading-[15px] text-muted-55">{count}</span>}
          </span>
        </AppLink>
      </div>
      {followed && <hr className="my-3 border-border/50" />}
    </>
  )
}
