import { memo, useRef } from "react"
import { useSnapshot } from "valtio"
import { compactAge } from "../lib/activityTime.ts"
import { Z_CHROME } from "../lib/layers.ts"
import { BAR_PX } from "../lib/phoneHeader.ts"
import { useSavedBoardAt } from "../lib/savedBoards.ts"
import { useNowMs } from "../lib/liveClock.ts"
import { store } from "../store.ts"
import { FAB_CLEARANCE } from "./PhoneNewThreadSheet.tsx"
import { SkeletonExit } from "./Skeleton.tsx"

/**
 * THE PHONE BOARD SAYING ITS ROWS ARE THE ONES IT KEPT (lib/savedBoards.ts), until the live board answers. Over
 * the list and above the bar, beside the + whose disc is taller, so a toast already stands clear of both. It is
 * centered while that leaves the + clear, then moves left, and only then wraps.
 *
 * A PHONE'S ALONE. What it opens on can be days old. A computer only ever draws a board this page showed, asks for
 * what changed in one round trip, and has never said so when a board on screen loses its connection.
 *
 * It comes in after a second, not a placeholder's 250ms. The rows are there to read either way, and on mobile data
 * the live board lands within that second on most opens, which drew half a note over a row and took it away again.
 */
const AFTER_MS = 1_000

/** Memoized: it stays mounted once the live board answers, and the board drawing it re-renders on every delta. */
export const SavedBoardNote = memo(function SavedBoardNote() {
  const savedAt = useSavedBoardAt()
  // What it says while it fades out, with no saved board left to speak of.
  const said = useRef(savedAt)
  if (savedAt !== null) said.current = savedAt
  return <SkeletonExit show={savedAt !== null}>{said.current !== null && <Note savedAt={said.current} />}</SkeletonExit>
})

function Note({ savedAt }: { savedAt: number }) {
  const { connection } = useSnapshot(store)
  const now = useNowMs()
  return (
    <div
      role="status"
      data-saved-board-note
      className={`skeleton-reveal pointer-events-none fixed inset-x-0 ${Z_CHROME} flex justify-center pl-4`}
      style={{ bottom: `calc(${BAR_PX + 16}px + env(safe-area-inset-bottom))`, paddingRight: FAB_CLEARANCE, animationDelay: `${AFTER_MS}ms` }}
    >
      <span aria-hidden style={{ width: FAB_CLEARANCE - 16 }} />
      {/* The 0.4px is moved from the top padding to the bottom: even ones set the caps 0.42px low (sans, 13px). */}
      <span className="max-w-full shrink-0 rounded-[15px] border text-center text-balance border-border bg-elevated px-3 pt-[3.6px] pb-[4.4px] text-[13px] leading-5 text-muted tabular-nums shadow-md shadow-shadow-ink/20">
        {connection === "closed" ? `Disconnected · Updated ${compactAge(new Date(savedAt).toISOString(), now)}` : "Updating…"}
      </span>
    </div>
  )
}
